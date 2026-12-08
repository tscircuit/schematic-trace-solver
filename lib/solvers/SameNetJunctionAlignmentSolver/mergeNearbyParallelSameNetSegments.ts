import type { Point } from "@tscircuit/math-utils"
import type { MspConnectionPairId } from "lib/solvers/MspConnectionPairSolver/MspConnectionPairSolver"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import {
  getRailOrientation,
  getVisibleTraceLength,
  getVisibleTraceSegmentCount,
  nearlyEqual,
  RAIL_ALIGNMENT_EPSILON,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import type { RailOrientation } from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/types"
import { simplifyPath } from "lib/solvers/TraceCleanupSolver/simplifyPath"
import {
  doesPathCoincideWithTraces,
  doesPathOverlapTraceStrokes,
} from "lib/utils/doesPathCoincideWithTraces"
import { getSharedPin } from "./getSharedPin"

const MAX_NEARBY_PARALLEL_RAIL_OFFSET = 0.8
const VISIBLE_LENGTH_IMPROVEMENT_EPSILON = 1e-6

interface OrthogonalSegment {
  segmentIndex: number
  orientation: RailOrientation
  coordinate: number
  minAlong: number
  maxAlong: number
  isMovable: boolean
}

interface MergeCandidate {
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  visibleLengthSaved: number
  segmentCountSaved: number
  offset: number
}

const countOrthogonalTurns = (path: Point[]) => {
  const simplified = simplifyPath(path)
  return Math.max(0, simplified.length - 2)
}

const getOrthogonalSegments = (path: Point[]): OrthogonalSegment[] => {
  const segments: OrthogonalSegment[] = []
  for (let index = 0; index < path.length - 1; index++) {
    const start = path[index]!
    const end = path[index + 1]!
    const orientation = getRailOrientation(start, end)
    if (!orientation) continue

    const previous = path[index - 1]
    const next = path[index + 2]
    const previousOrientation = previous
      ? getRailOrientation(previous, start)
      : null
    const nextOrientation = next ? getRailOrientation(end, next) : null
    const isMovable =
      index >= 1 &&
      index <= path.length - 3 &&
      previousOrientation !== null &&
      nextOrientation !== null &&
      previousOrientation !== orientation &&
      nextOrientation !== orientation

    const alongA = orientation === "vertical" ? start.y : start.x
    const alongB = orientation === "vertical" ? end.y : end.x
    segments.push({
      segmentIndex: index,
      orientation,
      coordinate: orientation === "vertical" ? start.x : start.y,
      minAlong: Math.min(alongA, alongB),
      maxAlong: Math.max(alongA, alongB),
      isMovable,
    })
  }
  return segments
}

const buildAlignedPath = (
  path: Point[],
  segment: OrthogonalSegment,
  targetCoordinate: number,
): Point[] =>
  simplifyPath(
    path.map((point, index) => {
      if (index !== segment.segmentIndex && index !== segment.segmentIndex + 1) {
        return point
      }
      return segment.orientation === "vertical"
        ? { ...point, x: targetCoordinate }
        : { ...point, y: targetCoordinate }
    }),
  )

const getTraceStateKey = (traces: SolvedTracePath[]) =>
  JSON.stringify(
    traces.map((trace) => ({
      mspPairId: trace.mspPairId,
      tracePath: trace.tracePath,
    })),
  )

/**
 * Merges nearby parallel interior trace segments belonging to the same net onto
 * the same X or Y coordinate when doing so reduces visible wire geometry and
 * passes all obstacle, label, junction, and cross-net clearance checks.
 */
export const mergeNearbyParallelSameNetSegments = ({
  traces,
  netLabelPlacements,
  netLabelConnectorTraceIds,
  tryApplyCandidate,
}: {
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  netLabelConnectorTraceIds: ReadonlySet<MspConnectionPairId>
  tryApplyCandidate: (params: {
    branchTrace: SolvedTracePath
    candidateTrace: SolvedTracePath
    traces: SolvedTracePath[]
    netLabelPlacements: NetLabelPlacement[]
  }) => {
    traces: SolvedTracePath[]
    netLabelPlacements: NetLabelPlacement[]
  } | null
}): {
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  mergedCount: number
} => {
  let outputTraces = [...traces]
  let outputNetLabelPlacements = [...netLabelPlacements]
  const seenStates = new Set([getTraceStateKey(outputTraces)])
  let mergedCount = 0
  const maxPasses = Math.max(1, traces.length * 4)

  for (let pass = 0; pass < maxPasses; pass++) {
    let bestCandidate: MergeCandidate | null = null

    for (const branchTrace of outputTraces) {
      if (netLabelConnectorTraceIds.has(branchTrace.mspPairId)) continue

      const branchSegments = getOrthogonalSegments(
        branchTrace.tracePath,
      ).filter((segment) => segment.isMovable)
      if (branchSegments.length === 0) continue

      const sameNetTraces = outputTraces.filter(
        (trace) => trace.globalConnNetId === branchTrace.globalConnNetId,
      )
      const otherNetTraces = outputTraces.filter(
        (trace) => trace.globalConnNetId !== branchTrace.globalConnNetId,
      )
      const baselineVisibleLength = getVisibleTraceLength(sameNetTraces)
      const baselineSegmentCount = getVisibleTraceSegmentCount(sameNetTraces)
      const baselineBranchTurns = countOrthogonalTurns(branchTrace.tracePath)

      for (const donorTrace of sameNetTraces) {
        if (donorTrace.mspPairId === branchTrace.mspPairId) continue
        if (netLabelConnectorTraceIds.has(donorTrace.mspPairId)) continue
        // Shared-pin pairs are governed by the endpoint-specific alignment
        // rules in alignSameNetJunctions.
        if (getSharedPin({ donorTrace, branchTrace })) continue

        const otherSameNetTraces = sameNetTraces.filter(
          (trace) => trace.mspPairId !== branchTrace.mspPairId,
        )
        const donorSegments = getOrthogonalSegments(donorTrace.tracePath)
        for (const branchSeg of branchSegments) {
          const branchSegmentPath = [
            branchTrace.tracePath[branchSeg.segmentIndex]!,
            branchTrace.tracePath[branchSeg.segmentIndex + 1]!,
          ]
          // Keep segments that already share a rail with another same-net trace.
          if (doesPathCoincideWithTraces(branchSegmentPath, otherSameNetTraces)) {
            continue
          }
          for (const donorSeg of donorSegments) {
            if (donorSeg.orientation !== branchSeg.orientation) continue

            const offset = Math.abs(donorSeg.coordinate - branchSeg.coordinate)
            if (
              nearlyEqual(donorSeg.coordinate, branchSeg.coordinate) ||
              offset > MAX_NEARBY_PARALLEL_RAIL_OFFSET
            ) {
              continue
            }

            const rangesOverlap =
              Math.min(donorSeg.maxAlong, branchSeg.maxAlong) >=
              Math.max(donorSeg.minAlong, branchSeg.minAlong) -
                RAIL_ALIGNMENT_EPSILON
            if (!rangesOverlap) continue

            const candidatePath = buildAlignedPath(
              branchTrace.tracePath,
              branchSeg,
              donorSeg.coordinate,
            )
            if (countOrthogonalTurns(candidatePath) > baselineBranchTurns) {
              continue
            }
            if (doesPathOverlapTraceStrokes(candidatePath, otherNetTraces)) {
              continue
            }

            const candidateTrace = { ...branchTrace, tracePath: candidatePath }
            const candidateNetTraces = sameNetTraces.map((trace) =>
              trace.mspPairId === branchTrace.mspPairId
                ? candidateTrace
                : trace,
            )
            const candidateVisibleLength =
              getVisibleTraceLength(candidateNetTraces)
            const candidateSegmentCount =
              getVisibleTraceSegmentCount(candidateNetTraces)
            const visibleLengthSaved =
              baselineVisibleLength - candidateVisibleLength
            const segmentCountSaved =
              baselineSegmentCount - candidateSegmentCount

            const improvesGeometry =
              visibleLengthSaved > VISIBLE_LENGTH_IMPROVEMENT_EPSILON ||
              (segmentCountSaved > 0 &&
                visibleLengthSaved >= -VISIBLE_LENGTH_IMPROVEMENT_EPSILON)
            if (!improvesGeometry) continue

            const applied = tryApplyCandidate({
              branchTrace,
              candidateTrace,
              traces: outputTraces,
              netLabelPlacements: outputNetLabelPlacements,
            })
            if (!applied) continue

            const stateKey = getTraceStateKey(applied.traces)
            if (seenStates.has(stateKey)) continue

            const isBetter =
              !bestCandidate ||
              visibleLengthSaved >
                bestCandidate.visibleLengthSaved +
                  VISIBLE_LENGTH_IMPROVEMENT_EPSILON ||
              (Math.abs(
                visibleLengthSaved - bestCandidate.visibleLengthSaved,
              ) <= VISIBLE_LENGTH_IMPROVEMENT_EPSILON &&
                (segmentCountSaved > bestCandidate.segmentCountSaved ||
                  (segmentCountSaved === bestCandidate.segmentCountSaved &&
                    offset < bestCandidate.offset)))
            if (isBetter) {
              bestCandidate = {
                traces: applied.traces,
                netLabelPlacements: applied.netLabelPlacements,
                visibleLengthSaved,
                segmentCountSaved,
                offset,
              }
            }
          }
        }
      }
    }

    if (!bestCandidate) break
    seenStates.add(getTraceStateKey(bestCandidate.traces))
    outputTraces = bestCandidate.traces
    outputNetLabelPlacements = bestCandidate.netLabelPlacements
    mergedCount++
  }

  return {
    traces: outputTraces,
    netLabelPlacements: outputNetLabelPlacements,
    mergedCount,
  }
}
