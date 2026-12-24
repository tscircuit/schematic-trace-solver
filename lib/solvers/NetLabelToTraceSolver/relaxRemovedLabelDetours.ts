import type { Point } from "@tscircuit/math-utils"
import {
  countPathIntersections,
  segmentsIntersect,
} from "lib/solvers/Example28Solver/geometry"
import { getAnchoredNetLabelRenderedBounds } from "lib/solvers/InlineNetLabelSolver/getAnchoredNetLabelRenderedBounds"
import type { InlineNetLabelPlacement } from "lib/solvers/InlineNetLabelSolver/InlineNetLabelSolver"
import type { MspConnectionPairId } from "lib/solvers/MspConnectionPairSolver/MspConnectionPairSolver"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { SingleNetLabelPlacementSolver } from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/SingleNetLabelPlacementSolver"
import { doesTraceRecoveryPathConflict } from "lib/solvers/NetLabelTraceRecovery/doesTraceRecoveryPathConflict"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import { findFirstCollision } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceSingleLineSolver2/collisions"
import { getObstacleRects } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceSingleLineSolver2/rect"
import type { InputProblem } from "lib/types/InputProblem"
import type { FacingDirection } from "lib/utils/dir"
import { pathIntersectsRenderedLabel } from "lib/utils/pathIntersectsRenderedLabel"
import { boundsOverlap } from "lib/utils/textBoxBounds"

const EPS = 1e-6
const LABEL_DETOUR_CLEARANCE = 0.1
const DETOUR_EDGE_TOLERANCE = 0.06
const SPAN_TOLERANCE = 0.02
const RELAXED_PIN_STUB_OFFSET = 0.2
const MIN_PIN_STUB_LENGTH = 0.1
const MIN_SHORTENING = 0.05

const isHorizontal = (a: Point, b: Point) => Math.abs(a.y - b.y) <= EPS
const isVertical = (a: Point, b: Point) => Math.abs(a.x - b.x) <= EPS

const compactConsecutivePoints = (path: Point[]) =>
  path.filter((point, index) => {
    const prev = path[index - 1]
    return (
      !prev ||
      Math.abs(point.x - prev.x) > EPS ||
      Math.abs(point.y - prev.y) > EPS
    )
  })

const mergeCollinearPoints = (path: Point[]) => {
  const compacted = compactConsecutivePoints(path)
  if (compacted.length < 3) return compacted
  const merged: Point[] = [compacted[0]!]
  for (let i = 1; i < compacted.length - 1; i++) {
    const prev = merged.at(-1)!
    const curr = compacted[i]!
    const next = compacted[i + 1]!
    if (
      (isHorizontal(prev, curr) && isHorizontal(curr, next)) ||
      (isVertical(prev, curr) && isVertical(curr, next))
    ) {
      continue
    }
    merged.push(curr)
  }
  merged.push(compacted.at(-1)!)
  return merged
}

const isValidOrthogonalPath = (path: Point[]) => {
  if (path.length < 2) return false
  for (let i = 0; i < path.length - 1; i++) {
    if (
      !isHorizontal(path[i]!, path[i + 1]!) &&
      !isVertical(path[i]!, path[i + 1]!)
    ) {
      return false
    }
  }
  for (let i = 0; i < path.length - 1; i++) {
    for (let j = i + 2; j < path.length - 1; j++) {
      if (segmentsIntersect(path[i]!, path[i + 1]!, path[j]!, path[j + 1]!)) {
        return false
      }
    }
  }
  return true
}

const countDifferentNetCrossings = (
  tracePath: Point[],
  globalConnNetId: string,
  otherTraces: SolvedTracePath[],
) =>
  otherTraces.reduce(
    (sum, other) =>
      sum +
      (other.globalConnNetId === globalConnNetId
        ? 0
        : countPathIntersections(tracePath, other.tracePath)),
    0,
  )

const getInlineLabelBounds = (label: InlineNetLabelPlacement) => ({
  minX: label.center.x - label.width / 2,
  maxX: label.center.x + label.width / 2,
  minY: label.center.y - label.height / 2,
  maxY: label.center.y + label.height / 2,
})

const hasDependentBranchOnShiftedSegments = ({
  trace,
  segmentIndex,
  allTraces,
}: {
  trace: SolvedTracePath
  segmentIndex: number
  allTraces: SolvedTracePath[]
}) => {
  const affectedSlice = trace.tracePath.slice(
    Math.max(0, segmentIndex - 1),
    Math.min(trace.tracePath.length, segmentIndex + 3),
  )
  for (const other of allTraces) {
    if (other === trace || other.globalConnNetId !== trace.globalConnNetId) {
      continue
    }
    const start = other.tracePath[0]
    const end = other.tracePath.at(-1)
    if (
      (start && tracePathContainsPoint(affectedSlice, start)) ||
      (end && tracePathContainsPoint(affectedSlice, end))
    ) {
      return true
    }
  }
  return false
}

const relocateAttachedLabel = ({
  label,
  updatedTrace,
  updatedTraces,
  otherLabels,
  inlineLabels,
  inputProblem,
}: {
  label: NetLabelPlacement
  updatedTrace: SolvedTracePath
  updatedTraces: SolvedTracePath[]
  otherLabels: NetLabelPlacement[]
  inlineLabels: InlineNetLabelPlacement[]
  inputProblem: InputProblem
}): NetLabelPlacement | null => {
  const traceMap = Object.fromEntries(
    updatedTraces.map((trace) => [trace.mspPairId, trace]),
  ) as Record<MspConnectionPairId, SolvedTracePath>
  const configuredOrientations = label.netId
    ? inputProblem.availableNetLabelOrientations[label.netId]
    : undefined
  const availableOrientations: FacingDirection[] =
    configuredOrientations && configuredOrientations.length > 0
      ? configuredOrientations
      : ["y+", "y-", "x+", "x-"]
  const isHorizontalLabel =
    label.orientation === "x+" || label.orientation === "x-"
  const netLabelWidth = isHorizontalLabel ? label.width : label.height
  const netLabelHeight = isHorizontalLabel ? label.height : label.width

  const placementSolver = new SingleNetLabelPlacementSolver({
    inputProblem,
    inputTraceMap: traceMap,
    overlappingSameNetTraceGroup: {
      globalConnNetId: label.globalConnNetId,
      netId: label.netId,
      netLabelText: label.netLabelText,
      overlappingTraces: updatedTrace,
      mspConnectionPairIds: label.mspConnectionPairIds,
    },
    availableOrientations,
    netLabelWidth,
    netLabelHeight,
  })
  placementSolver.solve()
  const relocated = placementSolver.netLabelPlacement
  if (!relocated) return null

  const candidateLabel: NetLabelPlacement = {
    ...label,
    orientation: relocated.orientation,
    anchorPoint: relocated.anchorPoint,
    center: relocated.center,
    width: relocated.width,
    height: relocated.height,
  }
  const candidateBounds = getAnchoredNetLabelRenderedBounds(candidateLabel)
  for (const other of otherLabels) {
    if (
      boundsOverlap(candidateBounds, getAnchoredNetLabelRenderedBounds(other))
    ) {
      return null
    }
  }
  for (const inlineLabel of inlineLabels) {
    if (boundsOverlap(candidateBounds, getInlineLabelBounds(inlineLabel))) {
      return null
    }
  }
  return candidateLabel
}

export const relaxRemovedLabelDetours = ({
  inputProblem,
  traces,
  netLabelPlacements,
  inlineNetLabelPlacements,
  removedPortOnlyLabels,
}: {
  inputProblem: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  inlineNetLabelPlacements: InlineNetLabelPlacement[]
  removedPortOnlyLabels: NetLabelPlacement[]
}): {
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
} => {
  if (removedPortOnlyLabels.length === 0) {
    return { traces, netLabelPlacements }
  }

  const obstacles = getObstacleRects(inputProblem)
  const outputTraces = [...traces]
  const outputLabels = [...netLabelPlacements]

  for (const removedLabel of removedPortOnlyLabels) {
    const rb = getAnchoredNetLabelRenderedBounds(removedLabel)
    const isHorizontalRemoved =
      removedLabel.orientation === "x+" || removedLabel.orientation === "x-"

    for (let traceIndex = 0; traceIndex < outputTraces.length; traceIndex++) {
      const trace = outputTraces[traceIndex]!
      if (trace.globalConnNetId === removedLabel.globalConnNetId) continue
      const pts = trace.tracePath
      if (pts.length < 4) continue

      for (let segIdx = 1; segIdx <= pts.length - 3; segIdx++) {
        const prev = pts[segIdx - 1]!
        const a = pts[segIdx]!
        const b = pts[segIdx + 1]!
        const next = pts[segIdx + 2]!

        let targetCoord: number | null = null
        let shiftAxis: "x" | "y" | null = null

        if (
          isHorizontalRemoved &&
          isVertical(a, b) &&
          isHorizontal(prev, a) &&
          isHorizontal(b, next)
        ) {
          const minY = Math.min(a.y, b.y)
          const maxY = Math.max(a.y, b.y)
          if (
            minY > rb.minY + SPAN_TOLERANCE ||
            maxY < rb.maxY - SPAN_TOLERANCE
          ) {
            continue
          }
          const nearOuter =
            removedLabel.orientation === "x+"
              ? Math.abs(a.x - (rb.maxX + LABEL_DETOUR_CLEARANCE)) <
                DETOUR_EDGE_TOLERANCE
              : Math.abs(a.x - (rb.minX - LABEL_DETOUR_CLEARANCE)) <
                DETOUR_EDGE_TOLERANCE
          if (!nearOuter) continue

          const relaxedX =
            removedLabel.orientation === "x+"
              ? removedLabel.anchorPoint.x + RELAXED_PIN_STUB_OFFSET
              : removedLabel.anchorPoint.x - RELAXED_PIN_STUB_OFFSET
          const shortens =
            removedLabel.orientation === "x+"
              ? relaxedX < a.x - MIN_SHORTENING
              : relaxedX > a.x + MIN_SHORTENING
          if (!shortens) continue

          if (segIdx === 1) {
            const origDir = Math.sign(a.x - prev.x)
            if (
              Math.sign(relaxedX - prev.x) !== origDir ||
              Math.abs(relaxedX - prev.x) < MIN_PIN_STUB_LENGTH - EPS
            ) {
              continue
            }
          }
          if (segIdx + 1 === pts.length - 2) {
            const origDir = Math.sign(b.x - next.x)
            if (
              Math.sign(relaxedX - next.x) !== origDir ||
              Math.abs(relaxedX - next.x) < MIN_PIN_STUB_LENGTH - EPS
            ) {
              continue
            }
          }
          targetCoord = relaxedX
          shiftAxis = "x"
        } else if (
          !isHorizontalRemoved &&
          isHorizontal(a, b) &&
          isVertical(prev, a) &&
          isVertical(b, next)
        ) {
          const minX = Math.min(a.x, b.x)
          const maxX = Math.max(a.x, b.x)
          if (
            minX > rb.minX + SPAN_TOLERANCE ||
            maxX < rb.maxX - SPAN_TOLERANCE
          ) {
            continue
          }
          const nearOuter =
            removedLabel.orientation === "y+"
              ? Math.abs(a.y - (rb.maxY + LABEL_DETOUR_CLEARANCE)) <
                DETOUR_EDGE_TOLERANCE
              : Math.abs(a.y - (rb.minY - LABEL_DETOUR_CLEARANCE)) <
                DETOUR_EDGE_TOLERANCE
          if (!nearOuter) continue

          const relaxedY =
            removedLabel.orientation === "y+"
              ? removedLabel.anchorPoint.y + RELAXED_PIN_STUB_OFFSET
              : removedLabel.anchorPoint.y - RELAXED_PIN_STUB_OFFSET
          const shortens =
            removedLabel.orientation === "y+"
              ? relaxedY < a.y - MIN_SHORTENING
              : relaxedY > a.y + MIN_SHORTENING
          if (!shortens) continue

          if (segIdx === 1) {
            const origDir = Math.sign(a.y - prev.y)
            if (
              Math.sign(relaxedY - prev.y) !== origDir ||
              Math.abs(relaxedY - prev.y) < MIN_PIN_STUB_LENGTH - EPS
            ) {
              continue
            }
          }
          if (segIdx + 1 === pts.length - 2) {
            const origDir = Math.sign(b.y - next.y)
            if (
              Math.sign(relaxedY - next.y) !== origDir ||
              Math.abs(relaxedY - next.y) < MIN_PIN_STUB_LENGTH - EPS
            ) {
              continue
            }
          }
          targetCoord = relaxedY
          shiftAxis = "y"
        }

        if (targetCoord === null || shiftAxis === null) continue
        if (
          hasDependentBranchOnShiftedSegments({
            trace,
            segmentIndex: segIdx,
            allTraces: outputTraces,
          })
        ) {
          continue
        }

        const rawCandidate = pts.map((point) => ({ ...point }))
        if (shiftAxis === "x") {
          rawCandidate[segIdx]!.x = targetCoord
          rawCandidate[segIdx + 1]!.x = targetCoord
        } else {
          rawCandidate[segIdx]!.y = targetCoord
          rawCandidate[segIdx + 1]!.y = targetCoord
        }
        const candidatePath = compactConsecutivePoints(rawCandidate)
        if (!isValidOrthogonalPath(candidatePath)) continue
        if (findFirstCollision(candidatePath, obstacles) !== null) continue

        const normalizedCandidatePath = mergeCollinearPoints(candidatePath)
        const otherTraces = outputTraces.filter((_, idx) => idx !== traceIndex)
        const normalizedOtherTraces = otherTraces.map((other) => ({
          ...other,
          tracePath: mergeCollinearPoints(other.tracePath),
        }))
        if (
          doesTraceRecoveryPathConflict(
            normalizedCandidatePath,
            normalizedOtherTraces,
          )
        ) {
          continue
        }

        const oldCrossings = countDifferentNetCrossings(
          mergeCollinearPoints(pts),
          trace.globalConnNetId,
          normalizedOtherTraces,
        )
        const newCrossings = countDifferentNetCrossings(
          normalizedCandidatePath,
          trace.globalConnNetId,
          normalizedOtherTraces,
        )
        if (newCrossings > oldCrossings) continue

        const attachedLabelIndices: number[] = []
        let hitsOtherLabel = false
        for (let li = 0; li < outputLabels.length; li++) {
          const label = outputLabels[li]!
          if (label.mspConnectionPairIds.includes(trace.mspPairId)) {
            attachedLabelIndices.push(li)
          } else if (pathIntersectsRenderedLabel(candidatePath, label)) {
            hitsOtherLabel = true
            break
          }
        }
        if (hitsOtherLabel) continue
        if (
          inlineNetLabelPlacements.some((label) =>
            pathIntersectsRenderedLabel(candidatePath, label),
          )
        ) {
          continue
        }

        const updatedTrace: SolvedTracePath = {
          ...trace,
          tracePath: candidatePath,
        }
        const candidateTraces = [...outputTraces]
        candidateTraces[traceIndex] = updatedTrace

        const nextLabels = [...outputLabels]
        let labelsValid = true
        for (const li of attachedLabelIndices) {
          const label = nextLabels[li]!
          const stillOnTrace = tracePathContainsPoint(
            candidatePath,
            label.anchorPoint,
          )
          if (stillOnTrace) continue
          const relocated = relocateAttachedLabel({
            label,
            updatedTrace,
            updatedTraces: candidateTraces,
            otherLabels: nextLabels.filter((_, idx) => idx !== li),
            inlineLabels: inlineNetLabelPlacements,
            inputProblem,
          })
          if (!relocated) {
            labelsValid = false
            break
          }
          nextLabels[li] = relocated
        }
        if (!labelsValid) continue

        outputTraces[traceIndex] = updatedTrace
        for (const li of attachedLabelIndices) {
          outputLabels[li] = nextLabels[li]!
        }
        break
      }
    }
  }

  return {
    traces: outputTraces,
    netLabelPlacements: outputLabels,
  }
}
