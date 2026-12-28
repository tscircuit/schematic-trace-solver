import type { PinId } from "lib/types/InputProblem"
import type { Point } from "@tscircuit/math-utils"
import { getSegmentIntersection } from "@tscircuit/math-utils/line-intersections"
import { moveAttachedLabelsToReroutedTrace } from "lib/solvers/Example28Solver/labelMovement"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import {
  getRailOrientation,
  getVisibleTraceLength,
  getVisibleTraceSegmentCount,
  pointsEqual,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import { simplifyPath } from "lib/solvers/TraceCleanupSolver/simplifyPath"
import { findPerpendicularPathCrossings } from "lib/solvers/TraceCleanupSolver/sub-solver/findIntersectionsWithObstacles"
import { getSharedPin } from "./getSharedPin"
import {
  pathEntersAnyNetLabel,
  pathIntersectsAnyNetLabel,
} from "./pathIntersectsAnyNetLabel"

interface CollapseSameNetCyclesInput {
  multiPinNetPinIds?: ReadonlySet<PinId>
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
}

interface PathCrossing {
  intersectionPoint: Point
  targetSegmentIndex: number
  donorSegmentIndex: number
}

interface CycleCollapseCandidate {
  originalTrace: SolvedTracePath
  tracePath: Point[]
  netLabelPlacements: NetLabelPlacement[]
  netVisibleLength: number
  netVisibleSegmentCount: number
}

const TRACE_LENGTH_EPSILON = 1e-6

const getTracePathStartingAtPin = (
  trace: SolvedTracePath,
  pin: Point,
): Point[] | null => {
  const pathStart = trace.tracePath[0]
  const pathEnd = trace.tracePath.at(-1)
  if (!pathStart || !pathEnd) return null
  if (pointsEqual(pathStart, pin)) return trace.tracePath
  if (pointsEqual(pathEnd, pin)) return [...trace.tracePath].reverse()
  return null
}

const getPerpendicularPathCrossings = (
  targetPath: Point[],
  donorPath: Point[],
): PathCrossing[] => {
  const crossings: PathCrossing[] = []
  const sharedEndpoint = targetPath[0]!

  for (
    let targetSegmentIndex = 0;
    targetSegmentIndex < targetPath.length - 1;
    targetSegmentIndex++
  ) {
    const targetStart = targetPath[targetSegmentIndex]!
    const targetEnd = targetPath[targetSegmentIndex + 1]!
    const targetOrientation = getRailOrientation(targetStart, targetEnd)
    if (!targetOrientation) continue

    for (
      let donorSegmentIndex = 0;
      donorSegmentIndex < donorPath.length - 1;
      donorSegmentIndex++
    ) {
      const donorStart = donorPath[donorSegmentIndex]!
      const donorEnd = donorPath[donorSegmentIndex + 1]!
      const donorOrientation = getRailOrientation(donorStart, donorEnd)
      if (!donorOrientation || donorOrientation === targetOrientation) continue

      const intersectionPoint = getSegmentIntersection(
        targetStart,
        targetEnd,
        donorStart,
        donorEnd,
      )
      if (
        !intersectionPoint ||
        pointsEqual(intersectionPoint, sharedEndpoint)
      ) {
        continue
      }

      crossings.push({
        intersectionPoint,
        targetSegmentIndex,
        donorSegmentIndex,
      })
    }
  }

  return crossings
}

const buildCollapsedSelfCyclePath = (
  path: Point[],
  firstSegmentIndex: number,
  secondSegmentIndex: number,
) => {
  const intersectionPoint = getSegmentIntersection(
    path[firstSegmentIndex]!,
    path[firstSegmentIndex + 1]!,
    path[secondSegmentIndex]!,
    path[secondSegmentIndex + 1]!,
  )
  if (!intersectionPoint) return path
  return simplifyPath([
    ...path.slice(0, firstSegmentIndex + 1),
    intersectionPoint,
    ...path.slice(secondSegmentIndex + 1),
  ])
}

const buildCollapsedCyclePath = ({
  targetTrace,
  targetPath,
  donorPath,
  crossing,
}: {
  targetTrace: SolvedTracePath
  targetPath: Point[]
  donorPath: Point[]
  crossing: PathCrossing
}) => {
  const pathFromSharedPin = simplifyPath([
    ...donorPath.slice(0, crossing.donorSegmentIndex + 1),
    crossing.intersectionPoint,
    ...targetPath.slice(crossing.targetSegmentIndex + 1),
  ])
  if (pointsEqual(targetTrace.tracePath[0]!, targetPath[0]!)) {
    return pathFromSharedPin
  }
  return pathFromSharedPin.reverse()
}

const getNetLabelPlacementsForCycleCollapse = ({
  targetTrace,
  tracePath,
  netLabelPlacements,
}: {
  targetTrace: SolvedTracePath
  tracePath: Point[]
  netLabelPlacements: NetLabelPlacement[]
}): NetLabelPlacement[] | null => {
  const candidateNetLabelPlacements = moveAttachedLabelsToReroutedTrace({
    trace: targetTrace,
    originalTracePath: targetTrace.tracePath,
    reroutedTracePath: tracePath,
    netLabelPlacements,
  })

  for (
    let labelIndex = 0;
    labelIndex < netLabelPlacements.length;
    labelIndex++
  ) {
    const label = netLabelPlacements[labelIndex]!
    if (label.globalConnNetId !== targetTrace.globalConnNetId) continue
    if (!tracePathContainsPoint(targetTrace.tracePath, label.anchorPoint)) {
      continue
    }
    const candidateLabel = candidateNetLabelPlacements[labelIndex]!
    if (!tracePathContainsPoint(tracePath, candidateLabel.anchorPoint)) {
      return null
    }
  }

  const otherNetLabelPlacements = candidateNetLabelPlacements.filter(
    (label) => label.globalConnNetId !== targetTrace.globalConnNetId,
  )
  if (
    pathIntersectsAnyNetLabel({
      path: tracePath,
      netLabelPlacements: otherNetLabelPlacements,
    })
  ) {
    return null
  }

  const sameNetLabelPlacements = candidateNetLabelPlacements.filter(
    (label) => label.globalConnNetId === targetTrace.globalConnNetId,
  )
  if (
    pathEntersAnyNetLabel({
      path: tracePath,
      netLabelPlacements: sameNetLabelPlacements,
    })
  ) {
    return null
  }
  return candidateNetLabelPlacements
}

const candidateIsBetter = (
  candidate: CycleCollapseCandidate,
  bestCandidate: CycleCollapseCandidate | null,
) => {
  if (!bestCandidate) return true
  const visibleLengthDelta =
    candidate.netVisibleLength - bestCandidate.netVisibleLength
  if (Math.abs(visibleLengthDelta) > TRACE_LENGTH_EPSILON) {
    return visibleLengthDelta < 0
  }
  return candidate.netVisibleSegmentCount < bestCandidate.netVisibleSegmentCount
}

const getBestCycleCollapseCandidate = ({
  targetTrace,
  traces,
  netLabelPlacements,
  multiPinNetPinIds,
}: {
  targetTrace: SolvedTracePath
  multiPinNetPinIds?: ReadonlySet<PinId>
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
}): CycleCollapseCandidate | null => {
  const sameNetTraces = traces.filter(
    (trace) => trace.globalConnNetId === targetTrace.globalConnNetId,
  )
  const baselineNetVisibleLength = getVisibleTraceLength(sameNetTraces)
  let bestCandidate: CycleCollapseCandidate | null = null

  const considerTracePath = (
    tracePath: Point[],
    originalTrace = targetTrace,
    retainedTrace?: SolvedTracePath,
  ) => {
    const candidateTrace = { ...originalTrace, tracePath }
    const candidateTargetVisibleLength = getVisibleTraceLength([candidateTrace])
    if (
      candidateTargetVisibleLength >
      getVisibleTraceLength([originalTrace]) + TRACE_LENGTH_EPSILON
    ) {
      return
    }
    // A third branch can end in the middle of the side we would discard.
    if (
      retainedTrace &&
      sameNetTraces.some((other) => {
        if (other === originalTrace || other === retainedTrace) return false
        return [other.tracePath[0], other.tracePath.at(-1)].some(
          (point) =>
            point &&
            tracePathContainsPoint(originalTrace.tracePath, point) &&
            !tracePathContainsPoint(tracePath, point) &&
            !tracePathContainsPoint(retainedTrace.tracePath, point),
        )
      })
    )
      return
    const candidateNetLabelPlacements = getNetLabelPlacementsForCycleCollapse({
      targetTrace: originalTrace,
      tracePath,
      netLabelPlacements,
    })
    if (!candidateNetLabelPlacements) return

    const candidateNetTraces = sameNetTraces.map((trace) => {
      if (trace === originalTrace) return candidateTrace
      return trace
    })
    const netVisibleLength = getVisibleTraceLength(candidateNetTraces)
    if (netVisibleLength >= baselineNetVisibleLength - TRACE_LENGTH_EPSILON) {
      return
    }
    const candidate: CycleCollapseCandidate = {
      originalTrace,
      tracePath,
      netLabelPlacements: candidateNetLabelPlacements,
      netVisibleLength,
      netVisibleSegmentCount: getVisibleTraceSegmentCount(candidateNetTraces),
    }
    if (candidateIsBetter(candidate, bestCandidate)) {
      bestCandidate = candidate
    }
  }

  // Comparing a path with itself reports each crossing in both directions.
  const selfCrossings = findPerpendicularPathCrossings(
    targetTrace.tracePath,
    targetTrace.tracePath,
    { includeTerminalSegments: true },
  ).filter(
    ({ pathSegmentIndex, otherPathSegmentIndex }) =>
      pathSegmentIndex < otherPathSegmentIndex,
  )
  for (const crossing of selfCrossings) {
    considerTracePath(
      buildCollapsedSelfCyclePath(
        targetTrace.tracePath,
        crossing.pathSegmentIndex,
        crossing.otherPathSegmentIndex,
      ),
    )
  }

  for (const donorTrace of sameNetTraces) {
    if (donorTrace.mspPairId === targetTrace.mspPairId) continue
    const sharedPin = getSharedPin({
      donorTrace,
      branchTrace: targetTrace,
    })
    if (!sharedPin) continue
    const targetPath = getTracePathStartingAtPin(targetTrace, sharedPin)
    const donorPath = getTracePathStartingAtPin(donorTrace, sharedPin)
    if (!targetPath || !donorPath) continue

    const crossings = getPerpendicularPathCrossings(targetPath, donorPath)
    for (const crossing of crossings) {
      const tracePath = buildCollapsedCyclePath({
        targetTrace,
        targetPath,
        donorPath,
        crossing,
      })
      if (!multiPinNetPinIds?.has(sharedPin.pinId)) {
        considerTracePath(tracePath)
        continue
      }
      considerTracePath(tracePath, targetTrace, donorTrace)
      // On a multi-pin net a third wire may already continue one side of
      // the loop. Compare both ways around this crossing before trimming
      // shared stubs, otherwise trace order can leave a jog in that rail.
      considerTracePath(
        buildCollapsedCyclePath({
          targetTrace: donorTrace,
          targetPath: donorPath,
          donorPath: targetPath,
          crossing: {
            intersectionPoint: crossing.intersectionPoint,
            targetSegmentIndex: crossing.donorSegmentIndex,
            donorSegmentIndex: crossing.targetSegmentIndex,
          },
        }),
        donorTrace,
        targetTrace,
      )
    }
  }

  return bestCandidate
}

export const collapseSameNetCycles = ({
  multiPinNetPinIds,
  traces,
  netLabelPlacements,
}: CollapseSameNetCyclesInput) => {
  const outputTraces = [...traces]
  let outputNetLabelPlacements = [...netLabelPlacements]
  let collapsedCycleCount = 0
  let traceIndex = 0

  while (traceIndex < outputTraces.length) {
    const targetTrace = outputTraces[traceIndex]!
    const candidate = getBestCycleCollapseCandidate({
      targetTrace,
      multiPinNetPinIds,
      traces: outputTraces,
      netLabelPlacements: outputNetLabelPlacements,
    })
    if (!candidate) {
      traceIndex++
      continue
    }

    outputTraces[outputTraces.indexOf(candidate.originalTrace)] = {
      ...candidate.originalTrace,
      tracePath: candidate.tracePath,
    }
    outputNetLabelPlacements = candidate.netLabelPlacements
    collapsedCycleCount++
    traceIndex = 0
  }

  return {
    traces: outputTraces,
    netLabelPlacements: outputNetLabelPlacements,
    collapsedCycleCount,
  }
}
