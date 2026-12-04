import type { Point } from "@tscircuit/math-utils"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import {
  getRailOrientation,
  getVisibleTraceLength,
  pointsEqual,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import { simplifyPath } from "lib/solvers/TraceCleanupSolver/simplifyPath"
import {
  getPinFacingAxis,
  isCoordinateOnPinFacingSide,
} from "./findNearestSharedPinExitRail"
import { getSameNetJunctions } from "lib/utils/getSameNetJunctions"
import { getSharedPin } from "./getSharedPin"

/** Extend the stem of an L-shaped branch to the parallel rail beside it. */
const getBranchPathOntoFacingRail = ({
  donorTrace,
  branchTrace,
  traces,
}: {
  donorTrace: SolvedTracePath
  branchTrace: SolvedTracePath
  traces: SolvedTracePath[]
}) => {
  const shared = getSharedPin({ donorTrace, branchTrace })
  if (!shared) return null
  const fromShared = (trace: SolvedTracePath) =>
    simplifyPath(
      trace.pins[0].pinId === shared.pinId
        ? trace.tracePath
        : [...trace.tracePath].reverse(),
    )
  const branch = fromShared(branchTrace)
  if (branch.length !== 3 || !pointsEqual(branch[0], shared)) return null

  const branchStartsAtSharedPin = branchTrace.pins[0].pinId === shared.pinId
  const terminal = branchTrace.pins[branchStartsAtSharedPin ? 1 : 0]
  const axis = getPinFacingAxis(terminal)
  if (!axis || !pointsEqual(branch[2], terminal)) return null

  const [start, turn, railStart, railEnd] = fromShared(donorTrace)
  const railOrientation = axis === "x" ? "vertical" : "horizontal"
  const stemOrientation = axis === "x" ? "horizontal" : "vertical"
  if (
    !railEnd ||
    !pointsEqual(start, shared) ||
    getRailOrientation(branch[0], branch[1]) !== railOrientation ||
    !tracePathContainsPoint([branch[0], branch[1]], turn) ||
    getRailOrientation(turn, railStart) !== stemOrientation ||
    getRailOrientation(railStart, railEnd) !== railOrientation ||
    getRailOrientation(branch[1], terminal) !== stemOrientation
  )
    return null

  const tap = { x: terminal.x, y: terminal.y, [axis]: railStart[axis] }
  if (
    !isCoordinateOnPinFacingSide({
      coordinate: tap[axis],
      axis,
      pin: terminal,
    }) ||
    !tracePathContainsPoint([railStart, railEnd], tap) ||
    pointsEqual(tap, railStart) ||
    pointsEqual(tap, railEnd)
  )
    return null

  // The donor already carries the shared pin. Keep only the new branch,
  // and count wire shared with any other branch just once.
  const tracePath = branchStartsAtSharedPin
    ? [tap, branch[2]]
    : [branch[2], tap]
  const otherTraces = traces.filter(
    (trace) =>
      trace !== branchTrace &&
      trace.globalConnNetId === branchTrace.globalConnNetId,
  )
  const before = getVisibleTraceLength([...otherTraces, branchTrace])
  const after = getVisibleTraceLength([
    ...otherTraces,
    { ...branchTrace, tracePath },
  ])
  if (after >= before - 1e-6) return null
  // An existing branch may end on the wire we would remove.
  if (
    getSameNetJunctions(branchTrace, otherTraces).some(
      (point) =>
        !tracePathContainsPoint(donorTrace.tracePath, point) &&
        !tracePathContainsPoint(tracePath, point),
    )
  )
    return null
  return { tracePath, tap }
}

export const shortenBranchesOntoFacingRails = ({
  traces,
  netLabelConnectorTraceIds,
  isClear,
}: {
  traces: SolvedTracePath[]
  netLabelConnectorTraceIds: ReadonlySet<string>
  isClear: (
    branch: SolvedTracePath,
    path: Point[],
    traces: SolvedTracePath[],
  ) => boolean
}) => {
  const output = [...traces]
  let shortenedCount = 0
  for (const [branchIndex, branchTrace] of output.entries()) {
    if (netLabelConnectorTraceIds.has(branchTrace.mspPairId)) continue
    for (const [hostIndex, donorTrace] of output.entries()) {
      if (
        hostIndex === branchIndex ||
        donorTrace.globalConnNetId !== branchTrace.globalConnNetId ||
        netLabelConnectorTraceIds.has(donorTrace.mspPairId)
      )
        continue
      const candidate = getBranchPathOntoFacingRail({
        donorTrace,
        branchTrace,
        traces: output,
      })
      if (!candidate || !isClear(branchTrace, candidate.tracePath, output))
        continue
      const { tap, tracePath } = candidate
      // Include the tee in both paths so schematic renderers mark the junction.
      const hostPath = donorTrace.tracePath
      if (!hostPath.some((point) => pointsEqual(point, tap))) {
        const index = hostPath.findIndex(
          (end, i) =>
            i > 0 && tracePathContainsPoint([hostPath[i - 1], end], tap),
        )
        if (index < 0) continue
        output[hostIndex] = {
          ...donorTrace,
          tracePath: [
            ...hostPath.slice(0, index),
            tap,
            ...hostPath.slice(index),
          ],
        }
      }
      output[branchIndex] = { ...branchTrace, tracePath }
      shortenedCount++
      break
    }
  }
  return { traces: output, shortenedCount }
}
