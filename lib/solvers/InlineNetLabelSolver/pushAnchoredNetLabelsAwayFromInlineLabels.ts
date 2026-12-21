import type { Bounds, Point } from "@tscircuit/math-utils"
import {
  getPinMap,
  getTracePins,
} from "lib/solvers/AvailableNetOrientationSolver/traces"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import { findPerpendicularPathCrossings } from "lib/solvers/TraceCleanupSolver/sub-solver/findIntersectionsWithObstacles"
import type { InputProblem } from "lib/types/InputProblem"
import { dir, type FacingDirection } from "lib/utils/dir"
import { boundsOverlap, getTextBoxBounds } from "lib/utils/textBoxBounds"
import { getAnchoredNetLabelRenderedBounds } from "./getAnchoredNetLabelRenderedBounds"
import type { InlineNetLabelPlacement } from "./InlineNetLabelSolver"

const LABEL_CLEARANCE = 0.05
const POINT_EPSILON = 1e-6
const CONTIGUOUS_LABEL_GAP = 0.01
const MAX_OUTWARD_DISTANCE = 5

const getInlineBounds = (placement: InlineNetLabelPlacement): Bounds => {
  const renderedWidth =
    placement.axis === "y" ? placement.height : placement.width
  const renderedHeight =
    placement.axis === "y" ? placement.width : placement.height
  return {
    minX: placement.center.x - renderedWidth / 2,
    maxX: placement.center.x + renderedWidth / 2,
    minY: placement.center.y - renderedHeight / 2,
    maxY: placement.center.y + renderedHeight / 2,
  }
}

const isHorizontalOrientation = (orientation: FacingDirection) =>
  orientation === "x-" || orientation === "x+"

/**
 * The stub an inline terminal label is drawn on occupies space just like its
 * text: an anchored label lying across the stub hides the wire the inline
 * label names.
 *
 * Only segments running along `orientation` are returned. A label pushed
 * outward slides off the end of such a stub, so the push is bounded by the
 * stub's length. A stub running across the push direction is not left behind
 * by moving outward; it stays with the inline blocking checks.
 */
const getInlineStubBoundsAlong = (
  placement: InlineNetLabelPlacement,
  orientation: FacingDirection,
): Bounds[] => {
  const path = placement.stubTracePath
  if (!path) return []
  const horizontal = isHorizontalOrientation(orientation)
  const bounds: Bounds[] = []
  for (let index = 0; index < path.length - 1; index++) {
    const start = path[index]!
    const end = path[index + 1]!
    const segmentIsHorizontal = Math.abs(start.y - end.y) <= POINT_EPSILON
    const segmentIsVertical = Math.abs(start.x - end.x) <= POINT_EPSILON
    if (horizontal ? !segmentIsHorizontal : !segmentIsVertical) continue
    bounds.push({
      minX: Math.min(start.x, end.x),
      maxX: Math.max(start.x, end.x),
      minY: Math.min(start.y, end.y),
      maxY: Math.max(start.y, end.y),
    })
  }
  return bounds
}

const pointsEqual = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) <= POINT_EPSILON && Math.abs(a.y - b.y) <= POINT_EPSILON

const pathIntersectsBounds = (path: Point[], bounds: Bounds) => {
  for (let index = 0; index < path.length - 1; index++) {
    const start = path[index]!
    const end = path[index + 1]!
    const segmentBounds: Bounds = {
      minX: Math.min(start.x, end.x),
      maxX: Math.max(start.x, end.x),
      minY: Math.min(start.y, end.y),
      maxY: Math.max(start.y, end.y),
    }
    if (boundsOverlap(segmentBounds, bounds)) return true
  }
  return false
}

const isPointOnPath = (point: Point, path: Point[]) => {
  for (let index = 0; index < path.length - 1; index++) {
    const start = path[index]!
    const end = path[index + 1]!
    const minX = Math.min(start.x, end.x) - POINT_EPSILON
    const maxX = Math.max(start.x, end.x) + POINT_EPSILON
    const minY = Math.min(start.y, end.y) - POINT_EPSILON
    const maxY = Math.max(start.y, end.y) + POINT_EPSILON
    const isHorizontal = Math.abs(start.y - end.y) <= POINT_EPSILON
    const isVertical = Math.abs(start.x - end.x) <= POINT_EPSILON
    if (
      ((isHorizontal && Math.abs(point.y - start.y) <= POINT_EPSILON) ||
        (isVertical && Math.abs(point.x - start.x) <= POINT_EPSILON)) &&
      point.x >= minX &&
      point.x <= maxX &&
      point.y >= minY &&
      point.y <= maxY
    ) {
      return true
    }
  }
  return false
}

const getRequiredOutwardDistance = (
  label: NetLabelPlacement,
  inlineBounds: Bounds[],
) => {
  let distance = 0
  // Only clear obstacles within the current proposal's clearance. A label elsewhere
  // on the same row must not force this label across the whole schematic.
  // Moving past one obstacle can encounter another, so continue until clear.
  for (let iteration = 0; iteration < inlineBounds.length; iteration++) {
    const labelBounds = getAnchoredNetLabelRenderedBounds(
      moveLabel(label, label.orientation, distance),
    )
    const horizontal = isHorizontalOrientation(label.orientation)
    const overlapping = inlineBounds.filter((bounds) =>
      boundsOverlap(labelBounds, {
        minX: bounds.minX - (horizontal ? LABEL_CLEARANCE : 0),
        maxX: bounds.maxX + (horizontal ? LABEL_CLEARANCE : 0),
        minY: bounds.minY - (horizontal ? 0 : LABEL_CLEARANCE),
        maxY: bounds.maxY + (horizontal ? 0 : LABEL_CLEARANCE),
      }),
    )
    if (overlapping.length === 0) break
    switch (label.orientation) {
      case "x-":
        distance +=
          labelBounds.maxX -
          Math.min(...overlapping.map((b) => b.minX)) +
          LABEL_CLEARANCE
        break
      case "x+":
        distance +=
          Math.max(...overlapping.map((b) => b.maxX)) -
          labelBounds.minX +
          LABEL_CLEARANCE
        break
      case "y-":
        distance +=
          labelBounds.maxY -
          Math.min(...overlapping.map((b) => b.minY)) +
          LABEL_CLEARANCE
        break
      case "y+":
        distance +=
          Math.max(...overlapping.map((b) => b.maxY)) -
          labelBounds.minY +
          LABEL_CLEARANCE
        break
    }
  }
  return distance
}

const moveLabel = (
  label: NetLabelPlacement,
  orientation: FacingDirection,
  distance: number,
): NetLabelPlacement => {
  const direction = dir(orientation)
  return {
    ...label,
    anchorPoint: {
      x: label.anchorPoint.x + direction.x * distance,
      y: label.anchorPoint.y + direction.y * distance,
    },
    center: {
      x: label.center.x + direction.x * distance,
      y: label.center.y + direction.y * distance,
    },
  }
}

const getDistanceToShoveBoundsPast = (
  obstacleBounds: Bounds,
  movingBounds: Bounds,
  orientation: FacingDirection,
) => {
  switch (orientation) {
    case "x-":
      return obstacleBounds.maxX - movingBounds.minX + LABEL_CLEARANCE
    case "x+":
      return movingBounds.maxX - obstacleBounds.minX + LABEL_CLEARANCE
    case "y-":
      return obstacleBounds.maxY - movingBounds.minY + LABEL_CLEARANCE
    case "y+":
      return movingBounds.maxY - obstacleBounds.minY + LABEL_CLEARANCE
  }
}

const boundsGapOnPerpendicularAxis = (
  a: Bounds,
  b: Bounds,
  orientation: FacingDirection,
) => {
  if (orientation === "x-" || orientation === "x+") {
    return Math.max(0, a.minY - b.maxY, b.minY - a.maxY)
  }
  return Math.max(0, a.minX - b.maxX, b.minX - a.maxX)
}

const sharesOwnerChip = (
  label: NetLabelPlacement,
  ownerChipIds: Set<string>,
  chipIdByPinId: Map<string, string>,
) =>
  label.pinIds.some((pinId) => ownerChipIds.has(chipIdByPinId.get(pinId) ?? ""))

const findConnectorTraceIndex = (
  label: NetLabelPlacement,
  traces: SolvedTracePath[],
  connectorTraceIds: ReadonlySet<string>,
) =>
  traces.findIndex((trace) => {
    if (trace.globalConnNetId !== label.globalConnNetId) return false
    if (!connectorTraceIds.has(trace.mspPairId)) return false
    const first = trace.tracePath[0]
    const last = trace.tracePath.at(-1)
    return Boolean(
      (first && pointsEqual(first, label.anchorPoint)) ||
        (last && pointsEqual(last, label.anchorPoint)),
    )
  })

const canAddConnectorAtAnchor = (
  label: NetLabelPlacement,
  traces: SolvedTracePath[],
  pinMap: ReturnType<typeof getPinMap>,
) => {
  if (
    label.pinIds.some((pinId) => {
      const pin = pinMap[pinId]
      return pin && pointsEqual(pin, label.anchorPoint)
    })
  ) {
    return true
  }
  return traces.some(
    (trace) =>
      trace.globalConnNetId === label.globalConnNetId &&
      isPointOnPath(label.anchorPoint, trace.tracePath),
  )
}

/**
 * A connector must not run through a pin that is not its label's own. On a
 * component's pin row it would be drawn as attached to that pin as well.
 */
const passesThroughOtherPin = ({
  connector,
  label,
  pinMap,
}: {
  connector: SolvedTracePath
  label: NetLabelPlacement
  pinMap: ReturnType<typeof getPinMap>
}) =>
  Object.values(pinMap).some(
    (pin) =>
      !label.pinIds.includes(pin.pinId) &&
      isPointOnPath(pin, connector.tracePath),
  )

const moveConnectorEndpoint = (
  trace: SolvedTracePath,
  oldAnchor: Point,
  newAnchor: Point,
): SolvedTracePath => {
  const tracePath = trace.tracePath.map((point) => ({ ...point }))
  if (pointsEqual(tracePath[0]!, oldAnchor)) tracePath[0] = newAnchor
  if (pointsEqual(tracePath.at(-1)!, oldAnchor)) {
    tracePath[tracePath.length - 1] = newAnchor
  }
  return { ...trace, tracePath }
}

const createConnectorTrace = ({
  label,
  labelIndex,
  newAnchor,
  pinMap,
}: {
  label: NetLabelPlacement
  labelIndex: number
  newAnchor: Point
  pinMap: ReturnType<typeof getPinMap>
}): SolvedTracePath => {
  const mspPairId = `inline-net-label-clearance-${labelIndex}-${label.netId ?? label.globalConnNetId}`
  return {
    mspPairId,
    dcConnNetId: label.dcConnNetId ?? label.globalConnNetId,
    globalConnNetId: label.globalConnNetId,
    userNetId: label.netId,
    pins: getTracePins(label, pinMap),
    tracePath: [label.anchorPoint, newAnchor],
    mspConnectionPairIds: [mspPairId],
    pinIds: label.pinIds,
  }
}

const getContiguousLabelGroup = ({
  triggerIndex,
  labels,
  chipIdByPinId,
}: {
  triggerIndex: number
  labels: NetLabelPlacement[]
  chipIdByPinId: Map<string, string>
}) => {
  const trigger = labels[triggerIndex]!
  const ownerChipIds = new Set(
    trigger.pinIds.flatMap((pinId) => {
      const chipId = chipIdByPinId.get(pinId)
      return chipId ? [chipId] : []
    }),
  )
  const candidates = labels
    .map((label, labelIndex) => ({ label, labelIndex }))
    .filter(
      ({ label }) =>
        label.orientation === trigger.orientation &&
        label.mspConnectionPairIds.length === 0 &&
        sharesOwnerChip(label, ownerChipIds, chipIdByPinId),
    )
  const group = new Set([triggerIndex])
  let changed = true
  while (changed) {
    changed = false
    for (const { label, labelIndex } of candidates) {
      if (group.has(labelIndex)) continue
      if (
        [...group].some(
          (memberIndex) =>
            boundsGapOnPerpendicularAxis(
              getAnchoredNetLabelRenderedBounds(labels[memberIndex]!),
              getAnchoredNetLabelRenderedBounds(label),
              trigger.orientation,
            ) <= CONTIGUOUS_LABEL_GAP,
        )
      ) {
        group.add(labelIndex)
        changed = true
      }
    }
  }
  return { group, ownerChipIds }
}

/**
 * Pushes conventional endpoint labels past nearby inline label text and past
 * inline terminal stubs that run alongside them.
 *
 * Contiguous conventional labels on the same component side move as a group,
 * keeping their connector tips aligned. When that new column encounters
 * another label belonging to the same component, the obstacle is shoved one
 * column farther outward and receives its own short connector. The entire
 * proposal is rejected if a chip, component text, inline label, fixed label,
 * unrelated trace, or another pin would still be hit.
 */
export const pushAnchoredNetLabelsAwayFromInlineLabels = ({
  inputProblem,
  traces,
  netLabelPlacements,
  inlineNetLabelPlacements,
  netLabelConnectorTraceIds = new Set<string>(),
}: {
  netLabelConnectorTraceIds?: ReadonlySet<string>
  inputProblem: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  inlineNetLabelPlacements: InlineNetLabelPlacement[]
}): {
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  movedLabelCount: number
  netLabelConnectorTraceIds: ReadonlySet<string>
} => {
  const connectorTraceIds = new Set(netLabelConnectorTraceIds)
  const outputTraces = traces.map((trace) => ({
    ...trace,
    tracePath: trace.tracePath.map((point) => ({ ...point })),
  }))
  const outputLabels = netLabelPlacements.map((label) => ({ ...label }))
  const inlineTextBounds = inlineNetLabelPlacements.map(getInlineBounds)
  const inlineBoundsByOrientation = new Map<FacingDirection, Bounds[]>()
  /** Inline label text plus the stubs a label facing `orientation` can clear. */
  const getInlineBoundsFor = (orientation: FacingDirection) => {
    let bounds = inlineBoundsByOrientation.get(orientation)
    if (!bounds) {
      bounds = [
        ...inlineTextBounds,
        ...inlineNetLabelPlacements.flatMap((placement) =>
          getInlineStubBoundsAlong(placement, orientation),
        ),
      ]
      inlineBoundsByOrientation.set(orientation, bounds)
    }
    return bounds
  }
  const pinMap = getPinMap(inputProblem)
  const chipIdByPinId = new Map<string, string>()
  for (const chip of inputProblem.chips) {
    for (const pin of chip.pins) chipIdByPinId.set(pin.pinId, chip.chipId)
  }
  const movedLabelIndices = new Set<number>()

  for (
    let triggerIndex = 0;
    triggerIndex < outputLabels.length;
    triggerIndex++
  ) {
    const trigger = outputLabels[triggerIndex]!
    const inlineBounds = getInlineBoundsFor(trigger.orientation)
    const distance = getRequiredOutwardDistance(trigger, inlineBounds)
    if (distance <= POINT_EPSILON || distance > MAX_OUTWARD_DISTANCE) continue

    const { group, ownerChipIds } = getContiguousLabelGroup({
      triggerIndex,
      labels: outputLabels,
      chipIdByPinId,
    })
    const distances = new Map<number, number>(
      [...group].map((labelIndex) => [labelIndex, distance]),
    )

    let failed = false
    for (let iteration = 0; iteration < outputLabels.length; iteration++) {
      let adjustedObstacle = false
      for (const [movingIndex, movingDistance] of distances) {
        const movingBounds = getAnchoredNetLabelRenderedBounds(
          moveLabel(
            outputLabels[movingIndex]!,
            trigger.orientation,
            movingDistance,
          ),
        )
        for (
          let obstacleIndex = 0;
          obstacleIndex < outputLabels.length;
          obstacleIndex++
        ) {
          if (obstacleIndex === movingIndex || group.has(obstacleIndex))
            continue
          const obstacle = outputLabels[obstacleIndex]!
          const existingObstacleDistance = distances.get(obstacleIndex) ?? 0
          const obstacleBounds = getAnchoredNetLabelRenderedBounds(
            moveLabel(obstacle, trigger.orientation, existingObstacleDistance),
          )
          if (!boundsOverlap(movingBounds, obstacleBounds)) continue
          if (
            !sharesOwnerChip(obstacle, ownerChipIds, chipIdByPinId) ||
            (findConnectorTraceIndex(
              obstacle,
              outputTraces,
              connectorTraceIds,
            ) === -1 &&
              !canAddConnectorAtAnchor(obstacle, outputTraces, pinMap))
          ) {
            failed = true
            break
          }
          const shoveDistance = getDistanceToShoveBoundsPast(
            getAnchoredNetLabelRenderedBounds(obstacle),
            movingBounds,
            trigger.orientation,
          )
          if (
            shoveDistance > MAX_OUTWARD_DISTANCE ||
            shoveDistance <= existingObstacleDistance + POINT_EPSILON
          ) {
            failed = true
            break
          }
          distances.set(obstacleIndex, shoveDistance)
          adjustedObstacle = true
        }
        if (failed) break
      }
      if (failed || !adjustedObstacle) break
    }
    if (failed) continue

    const proposals = new Map<number, NetLabelPlacement>()
    for (const [labelIndex, labelDistance] of distances) {
      proposals.set(
        labelIndex,
        moveLabel(
          outputLabels[labelIndex]!,
          trigger.orientation,
          labelDistance,
        ),
      )
    }

    const finalLabelAt = (labelIndex: number) =>
      proposals.get(labelIndex) ?? outputLabels[labelIndex]!
    for (const [labelIndex, movedLabel] of proposals) {
      const movedBounds = getAnchoredNetLabelRenderedBounds(movedLabel)
      if (inlineBounds.some((bounds) => boundsOverlap(movedBounds, bounds))) {
        failed = true
        break
      }
      if (
        inputProblem.chips.some((chip) =>
          boundsOverlap(movedBounds, {
            minX: chip.center.x - chip.width / 2,
            maxX: chip.center.x + chip.width / 2,
            minY: chip.center.y - chip.height / 2,
            maxY: chip.center.y + chip.height / 2,
          }),
        ) ||
        (inputProblem.textBoxes ?? []).some((textBox) =>
          boundsOverlap(movedBounds, getTextBoxBounds(textBox)),
        )
      ) {
        failed = true
        break
      }
      if (
        outputLabels.some(
          (_, otherIndex) =>
            otherIndex !== labelIndex &&
            boundsOverlap(
              movedBounds,
              getAnchoredNetLabelRenderedBounds(finalLabelAt(otherIndex)),
            ),
        )
      ) {
        failed = true
        break
      }
      if (
        outputTraces.some(
          (trace) =>
            trace.globalConnNetId !== movedLabel.globalConnNetId &&
            pathIntersectsBounds(trace.tracePath, movedBounds),
        )
      ) {
        failed = true
        break
      }
    }
    if (failed) continue

    const connectorUpdates: Array<{
      labelIndex: number
      connectorIndex: number
      trace: SolvedTracePath
    }> = []
    for (const [labelIndex, movedLabel] of proposals) {
      const label = outputLabels[labelIndex]!
      const connectorIndex = findConnectorTraceIndex(
        label,
        outputTraces,
        connectorTraceIds,
      )
      if (
        connectorIndex === -1 &&
        !canAddConnectorAtAnchor(label, outputTraces, pinMap)
      ) {
        failed = true
        break
      }
      const connector =
        connectorIndex === -1
          ? createConnectorTrace({
              label,
              labelIndex,
              newAnchor: movedLabel.anchorPoint,
              pinMap,
            })
          : moveConnectorEndpoint(
              outputTraces[connectorIndex]!,
              label.anchorPoint,
              movedLabel.anchorPoint,
            )
      const connectorObstructed =
        passesThroughOtherPin({ connector, label, pinMap }) ||
        connector.tracePath.slice(1).some((end, index) => {
          const start = connector.tracePath[index]!
          return (
            Math.abs(end.x - start.x) > POINT_EPSILON &&
            Math.abs(end.y - start.y) > POINT_EPSILON
          )
        }) ||
        outputTraces.some(
          (trace) =>
            trace.globalConnNetId !== connector.globalConnNetId &&
            findPerpendicularPathCrossings(
              connector.tracePath,
              trace.tracePath,
              { includeTerminalSegments: true },
            ).length > 0,
        ) ||
        inlineBounds.some((bounds) =>
          pathIntersectsBounds(connector.tracePath, bounds),
        ) ||
        inputProblem.chips.some(
          (chip) =>
            !ownerChipIds.has(chip.chipId) &&
            pathIntersectsBounds(connector.tracePath, {
              minX: chip.center.x - chip.width / 2,
              maxX: chip.center.x + chip.width / 2,
              minY: chip.center.y - chip.height / 2,
              maxY: chip.center.y + chip.height / 2,
            }),
        ) ||
        (inputProblem.textBoxes ?? []).some((textBox) =>
          pathIntersectsBounds(connector.tracePath, getTextBoxBounds(textBox)),
        ) ||
        outputLabels.some(
          (_, otherIndex) =>
            otherIndex !== labelIndex &&
            pathIntersectsBounds(
              connector.tracePath,
              getAnchoredNetLabelRenderedBounds(finalLabelAt(otherIndex)),
            ),
        )
      if (connectorObstructed) {
        failed = true
        break
      }
      connectorUpdates.push({ labelIndex, connectorIndex, trace: connector })
    }
    if (failed) continue

    for (const [labelIndex, movedLabel] of proposals) {
      outputLabels[labelIndex] = movedLabel
      movedLabelIndices.add(labelIndex)
    }
    for (const update of connectorUpdates) {
      connectorTraceIds.add(update.trace.mspPairId)
      if (update.connectorIndex === -1) outputTraces.push(update.trace)
      else outputTraces[update.connectorIndex] = update.trace
    }
  }

  return {
    traces: outputTraces,
    netLabelPlacements: outputLabels,
    movedLabelCount: movedLabelIndices.size,
    netLabelConnectorTraceIds: connectorTraceIds,
  }
}
