import type {
  NetLabelPlacement,
  OverlappingSameNetTraceGroup,
} from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { SingleNetLabelPlacementSolver } from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/SingleNetLabelPlacementSolver"
import { getOutputLabelCollisions } from "lib/solvers/InlineNetLabelSolver/getOutputLabelCollisions"
import { AvailableNetOrientationSolver } from "lib/solvers/AvailableNetOrientationSolver/AvailableNetOrientationSolver"
import type { MspConnectionPairId } from "lib/solvers/MspConnectionPairSolver/MspConnectionPairSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import type { InputProblem } from "lib/types/InputProblem"
import type { FacingDirection } from "lib/utils/dir"
import { getNetLabelWidthForConnection } from "lib/utils/getNetLabelWidthForConnection"

const FULL_ORIENTATIONS: FacingDirection[] = ["x+", "x-", "y+", "y-"]

/**
 * Recovers labels for multi-island named trace groups that failed initial
 * direct placement because neighboring rails boxed them in. Runs after rail
 * alignment so existing rails and labels remain fixed while newly seeded
 * labels are routed outward into open space via AvailableNetOrientationSolver.
 */
export function recoverFailedMultiIslandNetLabels({
  inputProblem,
  traces,
  netLabelPlacements,
  failedGroups,
  groupCountByGlobalNet,
  netLabelConnectorTraceIds,
}: {
  inputProblem: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  failedGroups: OverlappingSameNetTraceGroup[]
  groupCountByGlobalNet: Map<string, number>
  netLabelConnectorTraceIds: Set<MspConnectionPairId>
}): {
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
} {
  if (failedGroups.length === 0) {
    return { traces, netLabelPlacements }
  }

  let currentTraces = traces
  let currentLabels = netLabelPlacements

  for (const group of failedGroups) {
    if (group.portOnlyPinId || !group.netId) continue
    if ((groupCountByGlobalNet.get(group.globalConnNetId) ?? 0) <= 1) continue

    const constrainedOrientations =
      inputProblem.availableNetLabelOrientations[group.netId] ?? []
    if (constrainedOrientations.length === 0) continue

    const groupPairIds = new Set(group.mspConnectionPairIds ?? [])
    if (groupPairIds.size === 0) continue

    const alreadyLabeled = currentLabels.some(
      (label) =>
        label.globalConnNetId === group.globalConnNetId &&
        label.mspConnectionPairIds.some((id) => groupPairIds.has(id)),
    )
    if (alreadyLabeled) continue

    const inputTraceMap = Object.fromEntries(
      currentTraces.map((trace) => [trace.mspPairId, trace]),
    )
    const pinIds = group.overlappingTraces?.pins.map((p) => p.pinId) ?? []
    const netLabelWidth = getNetLabelWidthForConnection({
      inputProblem,
      netId: group.netId,
      pinIds,
      isPortOnlyLabel: false,
    })
    const netLabelHeight = inputProblem.netConnections.find(
      (nc) => nc.netId === group.netId,
    )?.netLabelHeight

    const fallbackSolver = new SingleNetLabelPlacementSolver({
      inputProblem,
      inputTraceMap,
      overlappingSameNetTraceGroup: group,
      availableOrientations: FULL_ORIENTATIONS,
      netLabelWidth,
      netLabelHeight,
    })
    fallbackSolver.solve()

    const seedLabel =
      fallbackSolver.netLabelPlacement &&
      !constrainedOrientations.includes(
        fallbackSolver.netLabelPlacement.orientation,
      )
        ? fallbackSolver.netLabelPlacement
        : fallbackSolver.getTraceCollisionFallbackPlacement(
            constrainedOrientations,
          )
    if (!seedLabel) continue

    const seedIndex = currentLabels.length
    const orientationSolver = new AvailableNetOrientationSolver({
      inputProblem,
      traces: currentTraces,
      netLabelPlacements: [...currentLabels, seedLabel],
      onlyLabelIndices: [seedIndex],
    })
    orientationSolver.solve()

    const placedLabel = orientationSolver.outputNetLabelPlacements[seedIndex]
    if (
      !placedLabel ||
      !constrainedOrientations.includes(placedLabel.orientation)
    ) {
      continue
    }

    const beforeCollisions = [
      ...getOutputLabelCollisions({
        traces: currentTraces,
        netLabelPlacements: currentLabels,
        inlineNetLabelPlacements: [],
      }),
    ].length
    const afterCollisions = [
      ...getOutputLabelCollisions({
        traces: orientationSolver.traces,
        netLabelPlacements: orientationSolver.outputNetLabelPlacements,
        inlineNetLabelPlacements: [],
      }),
    ].length
    if (afterCollisions > beforeCollisions) continue

    currentTraces = orientationSolver.traces
    currentLabels = orientationSolver.outputNetLabelPlacements
    for (const connectorId of orientationSolver.netLabelConnectorTraceIds) {
      netLabelConnectorTraceIds.add(connectorId)
    }
  }

  return { traces: currentTraces, netLabelPlacements: currentLabels }
}
