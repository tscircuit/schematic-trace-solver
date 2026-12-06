import type { Point } from "@tscircuit/math-utils"
import type { GraphicsObject } from "graphics-debug"
import { ChipObstacleSpatialIndex } from "lib/data-structures/ChipObstacleSpatialIndex"
import { BaseSolver } from "lib/solvers/BaseSolver/BaseSolver"
import { getPathLength } from "lib/solvers/Example28Solver/geometry"
import type { MspConnectionPairId } from "lib/solvers/MspConnectionPairSolver/MspConnectionPairSolver"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import {
  getCenterFromAnchor,
  getDimsForOrientation,
  getRectBounds,
} from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/geometry"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import type {
  ChipId,
  InputNetConnection,
  InputPin,
  InputProblem,
} from "lib/types/InputProblem"
import { dir, type FacingDirection } from "lib/utils/dir"
import { getNetLabelWidthForConnection } from "lib/utils/getNetLabelWidthForConnection"
import {
  getTextBoxBounds,
  rectIntersectsAnyTextBox,
} from "lib/utils/textBoxBounds"
import { AvailableNetOrientationObstacleIndex } from "./AvailableNetOrientationObstacleIndex"
import {
  EPS,
  LABEL_SEARCH_STEP,
  MAX_RECORDED_CANDIDATES,
  WICK_CLEARANCE,
} from "./constants"
import {
  getConnectorTracePath,
  getMaxSearchDistance,
  getSideDistances,
  isXOrientation,
  isYOrientation,
  rangesOverlap,
  rectsOverlap,
  simplifyOrthogonalPath,
  tracePathCrossesAnyTrace,
  tracePathIntersectsBounds,
} from "./geometry"
import { orderRoutedLabelsBeforeOverlappingPortLabels } from "./orderRoutedLabelsBeforeOverlappingPortLabels"
import {
  extendVerticalTracePathAtInteriorPoint,
  getPinMap,
  getTracePins,
  toNetLabelPlacementPatch,
} from "./traces"
import type {
  AvailableNetOrientationSolverParams,
  Bounds,
  CandidateLabel,
  CandidatePhase,
  CandidateStatus,
  ChipSide,
  EvaluatedCandidate,
} from "./types"
import { visualizeAvailableNetOrientationSolver } from "./visualize"

const LABEL_TRACE_CLEARANCE = 0.1
const MIN_DOWNWARD_GROUND_RAIL_EXTENSION = 0.2
const CONNECTED_PIN_ROW_OVERLAP_TOLERANCE = 0.1

export class AvailableNetOrientationSolver extends BaseSolver {
  inputProblem: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  /** Exact provenance for connector traces created by this solver. */
  readonly netLabelConnectorTraceIds = new Set<MspConnectionPairId>()

  outputNetLabelPlacements: NetLabelPlacement[]
  queuedLabelIndices: number[] = []
  currentLabelIndex: number | null = null
  currentLabel: NetLabelPlacement | null = null
  currentCandidateResults: EvaluatedCandidate[] = []
  private crowdedPortOnlyLabelIndices = new Set<number>()

  blockedStandaloneLabelIndex: number | null = null
  blockedStandaloneLabelTargetAnchorX: number | null = null
  private traceMap: Record<string, SolvedTracePath>
  private chipObstacleSpatialIndex: ChipObstacleSpatialIndex
  private maxSearchDistance: number
  private pinMap: Record<string, InputPin & { chipId: string }>
  private allPins: (InputPin & { chipId: string })[]
  private cachedForeignPinsLabel: NetLabelPlacement | null = null
  private cachedForeignPinsTraceCount = -1
  private cachedForeignPins: (InputPin & { chipId: string })[] = []
  private obstacleIndex: AvailableNetOrientationObstacleIndex

  constructor(params: AvailableNetOrientationSolverParams) {
    super()
    this.inputProblem = params.inputProblem
    this.traces = [...params.traces]
    this.netLabelPlacements = params.netLabelPlacements
    this.outputNetLabelPlacements = [...params.netLabelPlacements]
    this.traceMap = Object.fromEntries(
      this.traces.map((trace) => [trace.mspPairId, trace]),
    )
    this.pinMap = getPinMap(params.inputProblem)
    this.allPins = Object.values(this.pinMap)
    this.chipObstacleSpatialIndex =
      params.inputProblem._chipObstacleSpatialIndex ??
      new ChipObstacleSpatialIndex(params.inputProblem.chips)
    this.maxSearchDistance = getMaxSearchDistance(params.inputProblem)
    this.obstacleIndex = new AvailableNetOrientationObstacleIndex({
      chipObstacleSpatialIndex: this.chipObstacleSpatialIndex,
      netLabelPlacements: this.outputNetLabelPlacements,
      traces: this.traces,
    })
    this.crowdedPortOnlyLabelIndices = this.getCrowdedPortOnlyLabelIndices()
    this.queuedLabelIndices = this.getProcessableLabelIndices()
    this.setCurrentLabel(this.queuedLabelIndices[0] ?? null)
  }

  override getConstructorParams(): ConstructorParameters<
    typeof AvailableNetOrientationSolver
  >[0] {
    return {
      inputProblem: this.inputProblem,
      traces: this.traces,
      netLabelPlacements: this.netLabelPlacements,
    }
  }

  override _step() {
    const labelIndex = this.queuedLabelIndices.shift()
    if (labelIndex === undefined) {
      this.finish()
      return
    }

    this.processLabel(labelIndex)
  }

  getOutput() {
    return {
      traces: this.traces,
      netLabelPlacements: this.outputNetLabelPlacements,
      netLabelConnectorTraceIds: this.netLabelConnectorTraceIds,
    }
  }

  private getProcessableLabelIndices() {
    const indices: number[] = []

    for (let i = 0; i < this.outputNetLabelPlacements.length; i++) {
      if (this.shouldProcessLabel(this.outputNetLabelPlacements[i]!, i)) {
        indices.push(i)
      }
    }
    this.sortCrowdedTopBankByPin(indices)

    const orderedIndices = orderRoutedLabelsBeforeOverlappingPortLabels({
      labelIndices: indices,
      netLabelPlacements: this.outputNetLabelPlacements,
    })

    const blockedStandaloneLabelIndex = orderedIndices.find((index) => {
      const label = this.outputNetLabelPlacements[index]!
      const orientations = this.getAvailableOrientations(label)
      return (
        this.isPortOnlyLabel(label) &&
        this.isStandaloneSinglePinNetLabel(label) &&
        orientations.length === 1 &&
        isYOrientation(orientations[0]!) &&
        this.labelIntersectsDifferentNetTrace(label)
      )
    })
    if (blockedStandaloneLabelIndex === undefined) return orderedIndices
    this.blockedStandaloneLabelIndex = blockedStandaloneLabelIndex
    this.blockedStandaloneLabelTargetAnchorX = null

    const blockedLabel =
      this.outputNetLabelPlacements[blockedStandaloneLabelIndex]!
    const requiredOrientation = this.getAvailableOrientations(blockedLabel)[0]!
    const chipSide = this.getChipSideForPoint(blockedLabel.anchorPoint)
    const affectedSlots: number[] = []
    const labelsToOrder: number[] = []

    for (let slot = 0; slot < orderedIndices.length; slot++) {
      const index = orderedIndices[slot]!
      const label = this.outputNetLabelPlacements[index]!
      const orientations = this.getAvailableOrientations(label)
      if (
        this.getChipSideForPoint(label.anchorPoint) === chipSide &&
        orientations.length === 1 &&
        orientations[0] === requiredOrientation
      ) {
        affectedSlots.push(slot)
        labelsToOrder.push(index)
      }
    }

    // Place vertical labels on the same chip side from the outward end inward.
    // The standalone label is corrected first, then a lower neighbor yields
    // space during its own placement, keeping the standalone connector direct.
    labelsToOrder.sort((a, b) => {
      const aY = this.outputNetLabelPlacements[a]!.anchorPoint.y
      const bY = this.outputNetLabelPlacements[b]!.anchorPoint.y
      return requiredOrientation === "y+" ? bY - aY : aY - bY
    })
    const blockedLabelWidth = getNetLabelWidthForConnection({
      inputProblem: this.inputProblem,
      netId: blockedLabel.netId,
      pinIds: blockedLabel.pinIds,
      isPortOnlyLabel: this.isPortOnlyLabel(blockedLabel),
    })
    let columnLabelIndex: number | undefined
    if (blockedLabelWidth !== undefined) {
      columnLabelIndex = labelsToOrder.find((index) => {
        if (index === blockedStandaloneLabelIndex) return false
        const label = this.outputNetLabelPlacements[index]!
        return (
          getNetLabelWidthForConnection({
            inputProblem: this.inputProblem,
            netId: label.netId,
            pinIds: label.pinIds,
            isPortOnlyLabel: this.isPortOnlyLabel(label),
          }) === blockedLabelWidth
        )
      })
    }
    if (columnLabelIndex !== undefined) {
      const columnLabel = this.outputNetLabelPlacements[columnLabelIndex]!
      // Reuse the established same-width column instead of a nearby search step.
      this.blockedStandaloneLabelTargetAnchorX = this.getSearchStartAnchor(
        columnLabel,
        requiredOrientation,
      ).x
    }
    for (let i = 0; i < affectedSlots.length; i++) {
      orderedIndices[affectedSlots[i]!] = labelsToOrder[i]!
    }

    return orderedIndices
  }

  private sortCrowdedTopBankByPin(indices: number[]) {
    const slotsByChip = new Map<ChipId, number[]>()

    for (let slot = 0; slot < indices.length; slot++) {
      const labelIndex = indices[slot]!
      if (!this.crowdedPortOnlyLabelIndices.has(labelIndex)) continue
      const label = this.outputNetLabelPlacements[labelIndex]!
      if (this.getChipSideForPoint(label.anchorPoint) !== "top") continue
      const pin = this.pinMap[label.pinIds[0]!]
      if (!pin) continue
      const slots = slotsByChip.get(pin.chipId) ?? []
      slots.push(slot)
      slotsByChip.set(pin.chipId, slots)
    }

    for (const slots of slotsByChip.values()) {
      const labelIndices = slots
        .map((slot) => indices[slot]!)
        .sort((a, b) => {
          const aPin = this.pinMap[this.outputNetLabelPlacements[a]!.pinIds[0]!]
          const bPin = this.pinMap[this.outputNetLabelPlacements[b]!.pinIds[0]!]
          return aPin!.x - bPin!.x
        })
      for (let position = 0; position < slots.length; position++) {
        indices[slots[position]!] = labelIndices[position]!
      }
    }
  }

  private shouldProcessLabel(label: NetLabelPlacement, labelIndex: number) {
    const orientations = this.getAvailableOrientations(label)
    if (orientations.length === 0) return false
    if (!orientations.includes(label.orientation)) return true
    if (this.getTextBlockedMultiPinRailTraces(label, orientations[0]!)) {
      return true
    }

    const hasSingleVerticalOrientation =
      orientations.length === 1 && isYOrientation(orientations[0]!)
    if (hasSingleVerticalOrientation && this.isGroundLabel(label)) {
      const bounds = getRectBounds(label.center, label.width, label.height)
      const overlapsHorizontalConstraintMismatch =
        this.outputNetLabelPlacements.some((otherLabel, otherIndex) => {
          if (otherIndex === labelIndex) return false
          if (otherLabel.globalConnNetId === label.globalConnNetId) return false
          const otherBounds =
            this.getHorizontalConstraintMismatchBounds(otherLabel)
          return otherBounds ? rectsOverlap(bounds, otherBounds) : false
        })
      if (overlapsHorizontalConstraintMismatch) return true
    }

    if (!this.crowdedPortOnlyLabelIndices.has(labelIndex)) return false

    const bounds = getRectBounds(label.center, label.width, label.height)
    return this.outputNetLabelPlacements.some((otherLabel, otherIndex) => {
      if (otherIndex === labelIndex) return false
      if (otherLabel.globalConnNetId === label.globalConnNetId) return false
      return rectsOverlap(
        bounds,
        getRectBounds(otherLabel.center, otherLabel.width, otherLabel.height),
      )
    })
  }

  private getCrowdedPortOnlyLabelIndices() {
    const labelIndicesByChipAndSide = new Map<ChipId, Map<ChipSide, number[]>>()
    for (let i = 0; i < this.outputNetLabelPlacements.length; i++) {
      const label = this.outputNetLabelPlacements[i]!
      if (!this.isPortOnlyLabel(label)) continue
      if (!this.isStandaloneSinglePinNetLabel(label)) continue
      if (this.getAvailableOrientations(label).length === 0) continue
      const pin = this.pinMap[label.pinIds[0]!]
      if (!pin) continue
      const chipSide = this.getChipSideForPoint(label.anchorPoint)
      if (!chipSide) continue
      const labelIndicesBySide =
        labelIndicesByChipAndSide.get(pin.chipId) ??
        new Map<ChipSide, number[]>()
      const labelIndices = labelIndicesBySide.get(chipSide) ?? []
      labelIndices.push(i)
      labelIndicesBySide.set(chipSide, labelIndices)
      labelIndicesByChipAndSide.set(pin.chipId, labelIndicesBySide)
    }

    const crowdedIndices = new Set<number>()
    for (const labelIndicesBySide of labelIndicesByChipAndSide.values()) {
      for (const labelIndices of labelIndicesBySide.values()) {
        const hasWrongOrientation = labelIndices.some((index) => {
          const label = this.outputNetLabelPlacements[index]!
          return !this.getAvailableOrientations(label).includes(
            label.orientation,
          )
        })
        const hasOverlap = labelIndices.some((index, position) => {
          const label = this.outputNetLabelPlacements[index]!
          const bounds = getRectBounds(label.center, label.width, label.height)
          return labelIndices.slice(position + 1).some((otherIndex) => {
            const other = this.outputNetLabelPlacements[otherIndex]!
            return rectsOverlap(
              bounds,
              getRectBounds(other.center, other.width, other.height),
            )
          })
        })
        if (!hasWrongOrientation || !hasOverlap) continue
        for (const index of labelIndices) crowdedIndices.add(index)
      }
    }

    return crowdedIndices
  }

  private processLabel(labelIndex: number) {
    const label = this.outputNetLabelPlacements[labelIndex]!
    this.setCurrentLabel(labelIndex)
    this.currentCandidateResults = []

    const candidate = this.findCorrectedCandidate(label, labelIndex)
    if (!candidate) return

    this.applyCandidate(label, candidate, labelIndex)
  }

  private applyCandidate(
    label: NetLabelPlacement,
    candidate: EvaluatedCandidate,
    labelIndex: number,
  ) {
    this.outputNetLabelPlacements[labelIndex] = {
      ...label,
      ...toNetLabelPlacementPatch(candidate),
    }
    this.addConnectorTrace(label, candidate, labelIndex)
    this.obstacleIndex.rebuild({
      netLabelPlacements: this.outputNetLabelPlacements,
      traces: this.traces,
    })
  }

  private addConnectorTrace(
    label: NetLabelPlacement,
    candidate: EvaluatedCandidate,
    labelIndex: number,
  ) {
    if (candidate.phase === "trace-anchor") return

    if (candidate.phase === "downward-ground-rail-extension") {
      for (const mspPairId of label.mspConnectionPairIds) {
        const hostTrace = this.traceMap[mspPairId]
        if (!hostTrace) continue
        const extendedTracePath = extendVerticalTracePathAtInteriorPoint({
          tracePath: hostTrace.tracePath,
          sourcePoint: label.anchorPoint,
          extensionEndPoint: candidate.anchorPoint,
        })
        if (!extendedTracePath) continue
        hostTrace.tracePath = extendedTracePath
        return
      }
    }

    const tracePath = this.getCandidateConnectorTrace(
      label,
      candidate,
      labelIndex,
    )
    if (tracePath.length < 2) return

    const mspPairId = `available-net-orientation-${labelIndex}-${label.netId ?? label.globalConnNetId}`
    const connectorTrace: SolvedTracePath = {
      mspPairId,
      dcConnNetId: label.dcConnNetId ?? label.globalConnNetId,
      globalConnNetId: label.globalConnNetId,
      userNetId: label.netId,
      pins: getTracePins(label, this.pinMap),
      tracePath,
      mspConnectionPairIds: [mspPairId],
      pinIds: label.pinIds,
    }

    this.traces.push(connectorTrace)
    this.traceMap[mspPairId] = connectorTrace
    this.netLabelConnectorTraceIds.add(mspPairId)
  }

  private finish() {
    this.currentLabelIndex = null
    this.currentLabel = null
    this.currentCandidateResults = []
    this.solved = true
  }

  private setCurrentLabel(labelIndex: number | null) {
    this.currentLabelIndex = labelIndex
    this.currentLabel =
      labelIndex === null ? null : this.outputNetLabelPlacements[labelIndex]!
  }

  private findCorrectedCandidate(label: NetLabelPlacement, labelIndex: number) {
    const orientations = this.getAvailableOrientations(label)
    const requiredOrientation = orientations[0]!

    if (
      this.crowdedPortOnlyLabelIndices.has(labelIndex) &&
      this.getChipSideForPoint(label.anchorPoint) === "top" &&
      isYOrientation(requiredOrientation)
    ) {
      const topFanoutCandidate =
        this.findValidCrowdedTopVerticalFanoutCandidate(
          label,
          labelIndex,
          requiredOrientation,
        )
      if (topFanoutCandidate) return topFanoutCandidate
    }

    const netConnection = this.inputProblem.netConnections.find(
      (connection) => connection.netId === label.netId,
    )
    const isTwoPinNet = netConnection?.pinIds.length === 2
    const isDownwardGroundRail =
      netConnection?.isGround &&
      isXOrientation(label.orientation) &&
      orientations.length === 1 &&
      requiredOrientation === "y-" &&
      this.hasTraceContinuingInOrientation(label, "y+")
    const isDistanceSplitVerticalRail =
      (netConnection?.pinIds.length ?? 0) > 2 &&
      isYOrientation(requiredOrientation) &&
      this.hasPortOnlyLabelOnSameNet(label)
    const textBlockedMultiPinRailTraces = this.getTextBlockedMultiPinRailTraces(
      label,
      requiredOrientation,
    )
    const isPairedSameSidePowerRail =
      isYOrientation(requiredOrientation) &&
      this.hasOppositeVerticalRailOnSameChipSide(label, requiredOrientation)
    if (textBlockedMultiPinRailTraces) {
      const nearbyCandidate = this.findValidNearbyRailCandidate(
        label,
        requiredOrientation,
        labelIndex,
        textBlockedMultiPinRailTraces,
      )
      if (nearbyCandidate) return nearbyCandidate
    }
    if (
      orientations.length === 1 &&
      isYOrientation(requiredOrientation) &&
      this.isOutwardHorizontalFallback(label) &&
      this.hasTraceContinuingInOrientation(label, requiredOrientation) &&
      (isDistanceSplitVerticalRail || isPairedSameSidePowerRail)
    ) {
      const hostRailCandidate = this.findValidTraceAnchorCandidate(
        label,
        requiredOrientation,
        labelIndex,
      )
      if (hostRailCandidate) {
        const canUseHostRail = this.canPlaceVerticalLabelOnHostRail({
          candidate: hostRailCandidate,
          label,
          orientation: requiredOrientation,
        })
        if (canUseHostRail) return hostRailCandidate
        hostRailCandidate.selected = false
      }

      // Keep the established outward column when the direct rail end is not a
      // clear segment of the connected component side.
      const traceAnchorCandidate = this.findValidOutwardTraceAnchorCandidate(
        label,
        requiredOrientation,
        labelIndex,
      )
      if (traceAnchorCandidate) return traceAnchorCandidate
    }

    let crossingAlignedCandidate: EvaluatedCandidate | null = null
    if (
      isTwoPinNet &&
      orientations.length === 1 &&
      isYOrientation(requiredOrientation) &&
      this.hasTraceContinuingInOrientation(label, requiredOrientation)
    ) {
      // Keep two-pin vertical net labels aligned with the existing trace.
      const alignedCandidate = this.findValidCandidateInShiftColumn({
        label,
        labelIndex,
        orientation: requiredOrientation,
        direction: dir(requiredOrientation),
        baseAnchor: this.getWickOffsetAnchor(
          label.anchorPoint,
          requiredOrientation,
        ),
        maxSearchDistance: this.maxSearchDistance,
        outwardDistance: 0,
        stopOnTraceCollision: false,
      })
      if (alignedCandidate) {
        // Alignment is a preference, not a reason to extend the rail through
        // another net. Let the normal placement search try a local branch.
        const connectorTrace = this.getCandidateConnectorTrace(
          label,
          alignedCandidate,
          labelIndex,
        )
        if (
          !tracePathCrossesAnyTrace(
            connectorTrace,
            this.traceMap,
            label.globalConnNetId,
          )
        ) {
          return alignedCandidate
        }
        alignedCandidate.selected = false
        crossingAlignedCandidate = alignedCandidate
      }
    }

    const rotatedCandidate = this.findValidRotatedCandidate(
      label,
      labelIndex,
      orientations,
    )
    const rotatedCandidateNeedsLateralBranch =
      rotatedCandidate !== null &&
      Math.abs(rotatedCandidate.anchorPoint.x - label.anchorPoint.x) > EPS

    if (isDownwardGroundRail && rotatedCandidateNeedsLateralBranch) {
      const downwardRailCandidate = this.findValidCandidateInShiftColumn({
        label,
        labelIndex,
        orientation: requiredOrientation,
        direction: dir(requiredOrientation),
        baseAnchor: label.anchorPoint,
        maxSearchDistance: this.getSearchDistanceLimit(
          label,
          requiredOrientation,
        ),
        outwardDistance: 0,
        phase: "downward-ground-rail-extension",
        stopOnTraceCollision: false,
        connectorSource: label.anchorPoint,
        startDistance: MIN_DOWNWARD_GROUND_RAIL_EXTENSION,
      })
      if (downwardRailCandidate) return downwardRailCandidate
    }

    if (rotatedCandidate) return rotatedCandidate

    const traceAnchorCandidate = this.findValidTraceAnchorCandidate(
      label,
      orientations[0]!,
      labelIndex,
    )
    if (traceAnchorCandidate) return traceAnchorCandidate

    const shiftedCandidate = this.findValidShiftedCandidate(
      label,
      orientations[0]!,
      labelIndex,
    )
    if (shiftedCandidate) return shiftedCandidate

    const lateralCandidate = this.findValidLateralShiftedCandidate(
      label,
      orientations[0]!,
      labelIndex,
    )
    if (lateralCandidate) {
      // The nearest free lateral column can sit past neighbouring components,
      // so its connector runs through their traces. A label whose pin faces
      // away from the required orientation can instead turn around just
      // outside the pin, which keeps the connector local.
      const lateralConnectorTrace = this.getCandidateConnectorTrace(
        label,
        lateralCandidate,
        labelIndex,
      )
      if (
        tracePathCrossesAnyTrace(
          lateralConnectorTrace,
          this.traceMap,
          label.globalConnNetId,
        )
      ) {
        const uTurnCandidate = this.findValidOutwardUTurnCandidate({
          label,
          labelIndex,
          orientation: orientations[0]!,
          maxConnectorLength: getPathLength(lateralConnectorTrace),
        })
        if (uTurnCandidate) {
          lateralCandidate.selected = false
          return uTurnCandidate
        }
      }
      return lateralCandidate
    }

    // Wire crossings are allowed when no alternative placement is clear.
    // Preserve the required orientation instead of leaving an invalid label.
    if (crossingAlignedCandidate) crossingAlignedCandidate.selected = true
    return crossingAlignedCandidate
  }

  private findValidCrowdedTopVerticalFanoutCandidate(
    label: NetLabelPlacement,
    labelIndex: number,
    orientation: "y+" | "y-",
  ) {
    const pin = this.pinMap[label.pinIds[0]!]
    const chip = pin
      ? this.chipObstacleSpatialIndex.chips.find(
          (candidate) => candidate.chipId === pin.chipId,
        )
      : undefined
    if (!chip) return null

    const { width, height } = getDimsForOrientation({
      orientation,
      netLabelWidth: getNetLabelWidthForConnection({
        inputProblem: this.inputProblem,
        netId: label.netId,
        pinIds: label.pinIds,
        isPortOnlyLabel: this.isPortOnlyLabel(label),
      }),
      netLabelHeight: this.getNetLabelHeight(label),
    })

    const nextPinToRight = this.outputNetLabelPlacements
      .map((otherLabel, index) => ({
        index,
        pin: this.pinMap[otherLabel.pinIds[0]!],
      }))
      .filter(
        ({ index, pin: otherPin }) =>
          this.crowdedPortOnlyLabelIndices.has(index) &&
          otherPin?.chipId === pin.chipId &&
          otherPin.x > pin.x + EPS,
      )
      .sort((a, b) => a.pin!.x - b.pin!.x)[0]?.pin

    // A down-facing label uses the terminal right-hand escape. Interior
    // down-facing labels fall back to the general search instead of crossing
    // the remaining pin corridors.
    if (orientation === "y-" && nextPinToRight) return null

    const anchorX =
      orientation === "y-"
        ? Math.max(
            label.anchorPoint.x + LABEL_SEARCH_STEP,
            chip.bounds.maxX + width / 2 + LABEL_TRACE_CLEARANCE,
          )
        : Math.min(
            label.anchorPoint.x,
            (nextPinToRight?.x ?? chip.bounds.maxX) -
              LABEL_SEARCH_STEP -
              width / 2,
          )

    let highestPlacedLabelY = chip.bounds.maxY
    let lowestUpFacingLabelY = Number.POSITIVE_INFINITY
    let highestUpFacingLabelY = Number.NEGATIVE_INFINITY
    for (let index = 0; index < this.outputNetLabelPlacements.length; index++) {
      if (index === labelIndex) continue
      if (!this.crowdedPortOnlyLabelIndices.has(index)) continue
      if (this.queuedLabelIndices.includes(index)) continue
      const placedLabel = this.outputNetLabelPlacements[index]!
      const placedBounds = getRectBounds(
        placedLabel.center,
        placedLabel.width,
        placedLabel.height,
      )
      highestPlacedLabelY = Math.max(highestPlacedLabelY, placedBounds.maxY)
      if (placedLabel.orientation !== "y+") continue
      lowestUpFacingLabelY = Math.min(lowestUpFacingLabelY, placedBounds.minY)
      highestUpFacingLabelY = Math.max(highestUpFacingLabelY, placedBounds.maxY)
    }

    const stackedAnchorY =
      highestPlacedLabelY +
      LABEL_SEARCH_STEP +
      (orientation === "y-" ? height : 0)
    const hasUpFacingStack =
      Number.isFinite(lowestUpFacingLabelY) &&
      Number.isFinite(highestUpFacingLabelY)
    const centeredAnchorY = hasUpFacingStack
      ? (lowestUpFacingLabelY + highestUpFacingLabelY) / 2
      : stackedAnchorY
    const anchorYs =
      orientation === "y-"
        ? [centeredAnchorY, stackedAnchorY]
        : [stackedAnchorY]

    for (const anchorY of anchorYs) {
      if (anchorY - label.anchorPoint.y > this.maxSearchDistance + EPS) {
        continue
      }
      const candidate = this.createCandidate(
        label,
        { x: anchorX, y: anchorY },
        orientation,
      )
      const result = this.evaluateCandidate(
        candidate,
        label,
        labelIndex,
        "lateral-shift",
        anchorY - label.anchorPoint.y,
        anchorX - label.anchorPoint.x,
      )
      this.recordCandidateResult(result)
      if (result.status !== "valid") continue

      result.selected = true
      return result
    }

    return null
  }

  private hasTraceContinuingInOrientation(
    label: NetLabelPlacement,
    orientation: "y+" | "y-",
  ) {
    const direction = dir(orientation)
    return Object.values(this.traceMap).some((trace) => {
      if (trace.globalConnNetId !== label.globalConnNetId) return false
      const path = trace.tracePath
      return path.some((point, pointIndex) => {
        if (
          Math.abs(point.x - label.anchorPoint.x) > EPS ||
          Math.abs(point.y - label.anchorPoint.y) > EPS
        ) {
          return false
        }
        return [path[pointIndex - 1], path[pointIndex + 1]].some(
          (neighbor) =>
            neighbor &&
            Math.abs(neighbor.x - point.x) <= EPS &&
            (neighbor.y - point.y) * direction.y > EPS,
        )
      })
    })
  }

  private findValidRotatedCandidate(
    label: NetLabelPlacement,
    labelIndex: number,
    orientations: FacingDirection[],
  ) {
    for (const orientation of orientations) {
      const candidate = this.createCandidate(
        label,
        this.getSearchStartAnchor(label, orientation),
        orientation,
      )
      const result = this.evaluateCandidate(
        candidate,
        label,
        labelIndex,
        "rotate",
      )
      this.recordCandidateResult(result)
      if (result.status === "valid") {
        result.selected = true
        return result
      }
    }

    return null
  }

  private findValidTraceAnchorCandidate(
    label: NetLabelPlacement,
    orientation: FacingDirection,
    labelIndex: number,
  ) {
    const direction = dir(orientation)
    const { points } = this.getTraceAnchorCandidates(label, orientation)
    const candidatePoints = points.sort((a, b) => {
      const aAlongDirection = a.x * direction.x + a.y * direction.y
      const bAlongDirection = b.x * direction.x + b.y * direction.y
      return bAlongDirection - aAlongDirection
    })

    for (const anchorPoint of candidatePoints) {
      const candidate = this.createCandidate(label, anchorPoint, orientation)
      const result = this.evaluateCandidate(
        candidate,
        label,
        labelIndex,
        "trace-anchor",
      )
      this.recordCandidateResult(result)

      if (result.status === "valid") {
        result.selected = true
        return result
      }
    }

    return null
  }

  private findValidOutwardTraceAnchorCandidate(
    label: NetLabelPlacement,
    orientation: FacingDirection,
    labelIndex: number,
  ) {
    const direction = dir(orientation)
    const preservedColumnAnchor = this.getSearchStartAnchor(label, orientation)
    const { points, preferNearestBendOnOutwardRow } =
      this.getTraceAnchorCandidates(label, orientation)
    const candidatePoints = points.sort((a, b) => {
      const aAlongDirection = a.x * direction.x + a.y * direction.y
      const bAlongDirection = b.x * direction.x + b.y * direction.y
      if (!preferNearestBendOnOutwardRow) {
        return bAlongDirection - aAlongDirection
      }

      const aPerpendicularDistance = isYOrientation(orientation)
        ? Math.abs(a.x - preservedColumnAnchor.x)
        : Math.abs(a.y - preservedColumnAnchor.y)
      const bPerpendicularDistance = isYOrientation(orientation)
        ? Math.abs(b.x - preservedColumnAnchor.x)
        : Math.abs(b.y - preservedColumnAnchor.y)
      return (
        bAlongDirection - aAlongDirection ||
        aPerpendicularDistance - bPerpendicularDistance
      )
    })

    for (const connectorSource of candidatePoints) {
      const preservedColumnCandidate = this.createCandidate(
        label,
        {
          x: preservedColumnAnchor.x,
          y: connectorSource.y,
        },
        orientation,
        connectorSource,
      )
      const preservedColumnResult = this.evaluateCandidate(
        preservedColumnCandidate,
        label,
        labelIndex,
        "outward-trace-anchor",
      )
      this.recordCandidateResult(preservedColumnResult)
      if (preservedColumnResult.status === "valid") {
        preservedColumnResult.selected = true
        return preservedColumnResult
      }

      const outwardDirection = this.getPerpendicularOutwardDirection(
        connectorSource,
        orientation,
      )
      if (outwardDirection.x === 0 && outwardDirection.y === 0) continue

      for (
        let distance = LABEL_SEARCH_STEP;
        distance <= this.maxSearchDistance + EPS;
        distance += LABEL_SEARCH_STEP
      ) {
        const anchorPoint = {
          x: connectorSource.x + outwardDirection.x * distance,
          y: connectorSource.y + outwardDirection.y * distance,
        }
        const candidate = this.createCandidate(
          label,
          anchorPoint,
          orientation,
          connectorSource,
        )
        const result = this.evaluateCandidate(
          candidate,
          label,
          labelIndex,
          "outward-trace-anchor",
          distance,
        )
        this.recordCandidateResult(result)

        if (result.status === "valid") {
          result.selected = true
          return result
        }
      }
    }

    return null
  }

  private getTraceAnchorCandidates(
    label: NetLabelPlacement,
    orientation: FacingDirection,
  ) {
    const seen = new Set<string>()
    const points: Point[] = []
    const directHostTraceIds = new Set(label.mspConnectionPairIds ?? [])
    const connectedTraceIds = new Set(directHostTraceIds)

    if (isYOrientation(orientation)) {
      const connectedPinIds = new Set<string>()
      for (const traceId of connectedTraceIds) {
        for (const pinId of this.traceMap[traceId]?.pinIds ?? []) {
          connectedPinIds.add(pinId)
        }
      }
      // Multi-pin rails are routed as a chain of pairwise traces. Follow the
      // pairs only when they share both a pin and an aligned vertical rail,
      // which identifies one continuous rail. A shared pin alone can join
      // unrelated branches whose rail offsets are far apart; walking those
      // branches would extend the label connector across the schematic.
      let foundConnectedTrace = true
      while (foundConnectedTrace) {
        foundConnectedTrace = false
        for (const trace of Object.values(this.traceMap)) {
          if (connectedTraceIds.has(trace.mspPairId)) continue
          if (this.netLabelConnectorTraceIds.has(trace.mspPairId)) continue
          if (trace.globalConnNetId !== label.globalConnNetId) continue
          if (!trace.pinIds.some((pinId) => connectedPinIds.has(pinId)))
            continue
          const connectedTraces = [...connectedTraceIds].flatMap((traceId) => {
            const connectedTrace = this.traceMap[traceId]
            return connectedTrace ? [connectedTrace] : []
          })
          if (!this.sharesVerticalRailWithAny(trace, connectedTraces)) {
            continue
          }

          connectedTraceIds.add(trace.mspPairId)
          for (const pinId of trace.pinIds) connectedPinIds.add(pinId)
          foundConnectedTrace = true
        }
      }
    }

    for (const traceId of connectedTraceIds) {
      const trace = this.traceMap[traceId]
      if (!trace) continue
      for (const point of trace.tracePath) {
        const key = `${point.x.toFixed(9)},${point.y.toFixed(9)}`
        if (seen.has(key)) continue
        seen.add(key)
        points.push(point)
      }
    }

    const direction = dir(orientation)
    const furthestAlong = Math.max(
      ...points.map((point) => point.x * direction.x + point.y * direction.y),
    )
    const furthestRowPoints = points.filter(
      (point) =>
        Math.abs(
          point.x * direction.x + point.y * direction.y - furthestAlong,
        ) <= EPS,
    )
    const directHostPinIds = new Set(
      [...directHostTraceIds].flatMap(
        (traceId) => this.traceMap[traceId]?.pinIds ?? [],
      ),
    )
    const adjacentTraces = [...connectedTraceIds].flatMap((traceId) => {
      if (directHostTraceIds.has(traceId)) return []
      const trace = this.traceMap[traceId]
      if (!trace?.pinIds.some((pinId) => directHostPinIds.has(pinId))) return []
      return [trace]
    })

    return {
      points,
      railTraceIds: connectedTraceIds,
      // Prefer the nearest bend when the outward row is on a trace directly
      // adjacent to the label's host. Deeper transitive chains keep their
      // stable trace ordering.
      preferNearestBendOnOutwardRow: adjacentTraces.some((trace) =>
        furthestRowPoints.some((point) =>
          trace.tracePath.some(
            (tracePoint) =>
              Math.abs(tracePoint.x - point.x) <= EPS &&
              Math.abs(tracePoint.y - point.y) <= EPS,
          ),
        ),
      ),
    }
  }

  private sharesVerticalRailWithAny(
    trace: SolvedTracePath,
    otherTraces: SolvedTracePath[],
  ) {
    const verticalRailXs = new Set<number>()
    for (const otherTrace of otherTraces) {
      for (let i = 0; i < otherTrace.tracePath.length - 1; i++) {
        const start = otherTrace.tracePath[i]!
        const end = otherTrace.tracePath[i + 1]!
        if (
          Math.abs(start.x - end.x) <= EPS &&
          Math.abs(start.y - end.y) > EPS
        ) {
          verticalRailXs.add(start.x)
        }
      }
    }

    for (let i = 0; i < trace.tracePath.length - 1; i++) {
      const start = trace.tracePath[i]!
      const end = trace.tracePath[i + 1]!
      if (
        Math.abs(start.x - end.x) <= EPS &&
        Math.abs(start.y - end.y) > EPS &&
        [...verticalRailXs].some((x) => Math.abs(x - start.x) <= EPS)
      ) {
        return true
      }
    }

    return false
  }

  private getAvailableOrientations(label: NetLabelPlacement) {
    const effectiveNetId = label.netId ?? label.globalConnNetId
    return this.inputProblem.availableNetLabelOrientations[effectiveNetId] ?? []
  }

  private findValidShiftedCandidate(
    label: NetLabelPlacement,
    orientation: FacingDirection,
    labelIndex: number,
  ) {
    const direction = dir(orientation)
    const initialBaseAnchor = this.getSearchStartAnchor(label, orientation)
    const outwardDirection = this.getPerpendicularOutwardDirection(
      label.anchorPoint,
      orientation,
    )
    const maxSearchDistance = this.getSearchDistanceLimit(label, orientation)
    const maxOutwardDistance =
      outwardDirection.x === 0 && outwardDirection.y === 0
        ? 0
        : this.maxSearchDistance

    for (
      let outwardDistance = 0;
      outwardDistance <= maxOutwardDistance + EPS;
      outwardDistance += LABEL_SEARCH_STEP
    ) {
      const baseAnchor = {
        x: initialBaseAnchor.x + outwardDirection.x * outwardDistance,
        y: initialBaseAnchor.y + outwardDirection.y * outwardDistance,
      }
      const candidate = this.findValidCandidateInShiftColumn({
        label,
        labelIndex,
        orientation,
        direction,
        baseAnchor,
        maxSearchDistance,
        outwardDistance,
      })

      if (candidate) return candidate
    }

    return null
  }

  /**
   * When all candidates fail for the current (unshifted) position, try
   * shifting the label anchor laterally — x for y-orientations, y for
   * x-orientations — and re-attempting the required orientation.
   *
   * Offsets are tried in alternating sign order:
   *   -1·step, +1·step, -2·step, +2·step, …
   * so the nearest escape routes are tested first.
   */
  private findValidLateralShiftedCandidate(
    label: NetLabelPlacement,
    orientation: FacingDirection,
    labelIndex: number,
  ): EvaluatedCandidate | null {
    const direction = dir(orientation)
    const initialBaseAnchor = this.getSearchStartAnchor(label, orientation)

    // Lateral axis: perpendicular to the orientation direction
    const lateralDir: Point = {
      x: isYOrientation(orientation) ? 1 : 0,
      y: isXOrientation(orientation) ? 1 : 0,
    }

    const maxSteps = Math.ceil(this.maxSearchDistance / LABEL_SEARCH_STEP)

    for (let step = 1; step <= maxSteps; step++) {
      for (const sign of [-1, 1]) {
        const lateralOffset = sign * step * LABEL_SEARCH_STEP
        const baseAnchor = {
          x: initialBaseAnchor.x + lateralDir.x * lateralOffset,
          y: initialBaseAnchor.y + lateralDir.y * lateralOffset,
        }

        const maxSearchDistance = this.getLateralColumnMaxDistance(
          label,
          orientation,
          baseAnchor,
        )

        const candidate = this.findValidCandidateInShiftColumn({
          label,
          labelIndex,
          orientation,
          direction,
          baseAnchor,
          maxSearchDistance,
          outwardDistance: lateralOffset,
          phase: "lateral-shift",
        })

        if (candidate) return candidate
      }
    }

    return null
  }

  /**
   * A pin that faces away from the required orientation cannot hold the label
   * on its own row without the connector doubling back over the component.
   * Search positions beyond the pin instead: the connector leaves the pin
   * outward, runs laterally past the label body, and turns back into the
   * label anchor. Only labels anchored on a pin qualify, because the pin's
   * side of its component defines the outward direction. A candidate is
   * accepted when its connector is shorter than the lateral fallback's and
   * crosses no other net.
   */
  private findValidOutwardUTurnCandidate(params: {
    label: NetLabelPlacement
    labelIndex: number
    orientation: FacingDirection
    maxConnectorLength: number
  }): EvaluatedCandidate | null {
    const { label, labelIndex, orientation, maxConnectorLength } = params
    if (!this.isPortOnlyLabel(label)) return null

    const direction = dir(orientation)
    const outwardDirection = this.getChipOutwardDirection(label.anchorPoint)
    if (
      outwardDirection.x !== -direction.x ||
      outwardDirection.y !== -direction.y
    ) {
      return null
    }

    const { width, height } = this.createCandidate(
      label,
      label.anchorPoint,
      orientation,
    )
    const isVerticalLabel = isYOrientation(orientation)
    const labelLength = isVerticalLabel ? height : width
    const labelHalfSpan = (isVerticalLabel ? width : height) / 2
    const lateralDir: Point = {
      x: isVerticalLabel ? 1 : 0,
      y: isVerticalLabel ? 0 : 1,
    }
    const minOutwardDistance = labelLength + LABEL_SEARCH_STEP
    const maxOutwardDistance =
      minOutwardDistance + this.getSearchDistanceLimit(label, orientation)

    for (
      let lateralDistance = labelHalfSpan + LABEL_SEARCH_STEP;
      // The connector is at least this long: out past the label, across, and
      // one step back into the anchor.
      minOutwardDistance + lateralDistance + 2 * LABEL_SEARCH_STEP <
      maxConnectorLength - EPS;
      lateralDistance += LABEL_SEARCH_STEP
    ) {
      for (const sign of [-1, 1]) {
        const lateralOffset = sign * lateralDistance
        for (
          let outwardDistance = minOutwardDistance;
          outwardDistance <= maxOutwardDistance + EPS;
          outwardDistance += LABEL_SEARCH_STEP
        ) {
          const anchorPoint = {
            x:
              label.anchorPoint.x +
              lateralDir.x * lateralOffset +
              outwardDirection.x * outwardDistance,
            y:
              label.anchorPoint.y +
              lateralDir.y * lateralOffset +
              outwardDirection.y * outwardDistance,
          }
          const result = this.evaluateCandidate(
            this.createCandidate(label, anchorPoint, orientation),
            label,
            labelIndex,
            "outward-u-turn",
            outwardDistance,
            lateralOffset,
          )
          this.recordCandidateResult(result)
          if (result.status !== "valid") continue

          const connectorTrace = this.getCandidateConnectorTrace(
            label,
            result,
            labelIndex,
          )
          if (
            getPathLength(connectorTrace) >= maxConnectorLength - EPS ||
            tracePathCrossesAnyTrace(
              connectorTrace,
              this.traceMap,
              label.globalConnNetId,
            )
          ) {
            continue
          }

          result.selected = true
          return result
        }
      }
    }

    return null
  }

  private findValidCandidateInShiftColumn(params: {
    label: NetLabelPlacement
    labelIndex: number
    orientation: FacingDirection
    direction: Point
    baseAnchor: Point
    maxSearchDistance: number
    outwardDistance: number
    phase?: CandidatePhase
    stopOnTraceCollision?: boolean
    connectorSource?: Point
    startDistance?: number
  }) {
    const {
      label,
      labelIndex,
      orientation,
      direction,
      baseAnchor,
      maxSearchDistance,
      outwardDistance,
      phase = "shift",
      stopOnTraceCollision = true,
      connectorSource,
      startDistance = LABEL_SEARCH_STEP,
    } = params

    for (
      let distance = startDistance;
      distance <= maxSearchDistance + EPS;
      distance += LABEL_SEARCH_STEP
    ) {
      const anchorPoint = {
        x: baseAnchor.x + direction.x * distance,
        y: baseAnchor.y + direction.y * distance,
      }
      const projectedConnectorSource =
        connectorSource ??
        (phase === "lateral-shift"
          ? this.findProjectedConnectorSourceOnHostTrace(
              label,
              anchorPoint,
              orientation,
            )
          : undefined)
      const candidate = this.createCandidate(
        label,
        anchorPoint,
        orientation,
        projectedConnectorSource,
      )
      const result = this.evaluateCandidate(
        candidate,
        label,
        labelIndex,
        phase,
        distance,
        outwardDistance,
      )
      this.recordCandidateResult(result)

      if (result.status === "valid") {
        result.selected = true
        return result
      }
      // A downward ground branch projected onto its existing trace can reach a
      // clear position below a crossing trace.
      if (
        stopOnTraceCollision &&
        result.status === "trace-collision" &&
        (!projectedConnectorSource ||
          orientation !== "y-" ||
          !this.isGroundLabel(label))
      )
        break
    }

    return null
  }

  private evaluateCandidate(
    candidate: CandidateLabel,
    label: NetLabelPlacement,
    labelIndex: number,
    phase: CandidatePhase,
    distance?: number,
    outwardDistance?: number,
  ): EvaluatedCandidate {
    const status = this.getCandidateStatus({
      candidate,
      label,
      labelIndex,
      phase,
    })
    return {
      ...candidate,
      phase,
      distance,
      outwardDistance,
      selected: false,
      status,
    }
  }

  private recordCandidateResult(candidate: EvaluatedCandidate) {
    this.stats.candidateEvaluations = (this.stats.candidateEvaluations ?? 0) + 1
    if (this.currentCandidateResults.length < MAX_RECORDED_CANDIDATES) {
      this.currentCandidateResults.push(candidate)
    } else if (candidate.status === "valid") {
      this.currentCandidateResults[MAX_RECORDED_CANDIDATES - 1] = candidate
    }
    this.stats.maxRecordedCandidates = Math.max(
      this.stats.maxRecordedCandidates ?? 0,
      this.currentCandidateResults.length,
    )
  }

  private getCandidateConnectorTrace(
    label: NetLabelPlacement,
    candidate: Pick<
      EvaluatedCandidate,
      | "anchorPoint"
      | "connectorSource"
      | "connectorTracePath"
      | "orientation"
      | "phase"
    >,
    labelIndex: number,
  ) {
    if (candidate.connectorTracePath) {
      return candidate.connectorTracePath
    }

    if (
      this.crowdedPortOnlyLabelIndices.has(labelIndex) &&
      this.getChipSideForPoint(label.anchorPoint) === "top" &&
      isYOrientation(candidate.orientation)
    ) {
      // Top-edge vertical labels use the target row as their bend row. This
      // makes every connector leave the pin upward first, instead of creating
      // a low horizontal bus that the overlap solver later pushes below the
      // component. It also gives a y- ground label the desired up-then-right
      // connector while preserving its required facing direction.
      return simplifyOrthogonalPath([
        label.anchorPoint,
        { x: label.anchorPoint.x, y: candidate.anchorPoint.y },
        candidate.anchorPoint,
      ])
    }

    if (candidate.connectorSource) {
      return getConnectorTracePath(
        candidate.connectorSource,
        candidate.anchorPoint,
        candidate.orientation,
      )
    }

    if (candidate.phase === "outward-u-turn") {
      // Bend one step beyond the label anchor so the connector enters the
      // label from behind instead of passing through its body.
      const orientDir = dir(candidate.orientation)
      const bendPoint = {
        x: candidate.anchorPoint.x - orientDir.x * LABEL_SEARCH_STEP,
        y: candidate.anchorPoint.y - orientDir.y * LABEL_SEARCH_STEP,
      }
      return simplifyOrthogonalPath(
        isYOrientation(candidate.orientation)
          ? [
              label.anchorPoint,
              { x: label.anchorPoint.x, y: bendPoint.y },
              bendPoint,
              candidate.anchorPoint,
            ]
          : [
              label.anchorPoint,
              { x: bendPoint.x, y: label.anchorPoint.y },
              bendPoint,
              candidate.anchorPoint,
            ],
      )
    }

    if (candidate.phase === "lateral-shift") {
      const chipOutwardDir = this.crowdedPortOnlyLabelIndices.has(labelIndex)
        ? this.getChipOutwardDirection(label.anchorPoint)
        : (() => {
            const orientDir = dir(candidate.orientation)
            return { x: -orientDir.x, y: -orientDir.y }
          })()
      const kickedSource = {
        x: label.anchorPoint.x + chipOutwardDir.x * LABEL_SEARCH_STEP,
        y: label.anchorPoint.y + chipOutwardDir.y * LABEL_SEARCH_STEP,
      }
      return simplifyOrthogonalPath([
        label.anchorPoint,
        ...getConnectorTracePath(
          kickedSource,
          candidate.anchorPoint,
          candidate.orientation,
        ),
      ])
    }

    return getConnectorTracePath(
      label.anchorPoint,
      candidate.anchorPoint,
      candidate.orientation,
    )
  }

  /**
   * A laterally shifted label can branch directly from the interior of its
   * existing host trace. Prefer that tee over running a new connector beside
   * the host trace from the old label anchor.
   */
  private findProjectedConnectorSourceOnHostTrace(
    label: NetLabelPlacement,
    targetAnchor: Point,
    orientation: FacingDirection,
  ): Point | undefined {
    const orientationDirection = dir(orientation)
    const projectedSources: Point[] = []

    for (const traceId of label.mspConnectionPairIds) {
      const hostTrace = this.traceMap[traceId]
      if (!hostTrace) continue

      for (
        let pointIndex = 0;
        pointIndex < hostTrace.tracePath.length - 1;
        pointIndex++
      ) {
        const start = hostTrace.tracePath[pointIndex]!
        const end = hostTrace.tracePath[pointIndex + 1]!
        const segmentIsPerpendicularToLabel = isYOrientation(orientation)
          ? Math.abs(start.y - end.y) <= EPS
          : Math.abs(start.x - end.x) <= EPS
        if (!segmentIsPerpendicularToLabel) continue

        const source = isYOrientation(orientation)
          ? { x: targetAnchor.x, y: start.y }
          : { x: start.x, y: targetAnchor.y }
        if (
          !tracePathContainsPoint([start, end], label.anchorPoint) ||
          !tracePathContainsPoint([start, end], source)
        ) {
          continue
        }

        const targetDistanceAlongOrientation =
          (targetAnchor.x - source.x) * orientationDirection.x +
          (targetAnchor.y - source.y) * orientationDirection.y
        if (targetDistanceAlongOrientation >= -EPS) {
          projectedSources.push(source)
        }
      }
    }

    return projectedSources.sort(
      (first, second) =>
        Math.abs(first.x - targetAnchor.x) +
        Math.abs(first.y - targetAnchor.y) -
        (Math.abs(second.x - targetAnchor.x) +
          Math.abs(second.y - targetAnchor.y)),
    )[0]
  }

  private isStandaloneSinglePinNetLabel(label: NetLabelPlacement) {
    return this.inputProblem.netConnections.some(
      (connection) =>
        connection.netId === label.netId &&
        connection.pinIds.length === 1 &&
        connection.pinIds[0] === label.pinIds[0],
    )
  }

  private labelIntersectsDifferentNetTrace(label: NetLabelPlacement) {
    const { width, height } = getDimsForOrientation({
      orientation: label.orientation,
      netLabelWidth: getNetLabelWidthForConnection({
        inputProblem: this.inputProblem,
        netId: label.netId,
        pinIds: label.pinIds,
        isPortOnlyLabel: this.isPortOnlyLabel(label),
      }),
      netLabelHeight: this.getNetLabelHeight(label),
    })
    const center = getCenterFromAnchor(
      label.anchorPoint,
      label.orientation,
      width,
      height,
    )
    const bounds = getRectBounds(center, width, height)
    return Object.values(this.traceMap).some(
      (trace) =>
        trace.globalConnNetId !== label.globalConnNetId &&
        tracePathIntersectsBounds(trace.tracePath, bounds),
    )
  }

  private getSearchStartAnchor(
    label: NetLabelPlacement,
    orientation: FacingDirection,
  ) {
    const anchorPoint = this.getWickOffsetAnchor(label.anchorPoint, orientation)
    const { width, height } = getDimsForOrientation({
      orientation,
      netLabelWidth: getNetLabelWidthForConnection({
        inputProblem: this.inputProblem,
        netId: label.netId,
        pinIds: label.pinIds,
        isPortOnlyLabel: this.isPortOnlyLabel(label),
      }),
      netLabelHeight: this.getNetLabelHeight(label),
    })

    const searchStartAnchor = this.getSideOffsetAnchor({
      anchorPoint,
      labelAnchorPoint: label.anchorPoint,
      orientation,
      width,
      height,
    })
    if (
      this.blockedStandaloneLabelIndex !== null &&
      label ===
        this.outputNetLabelPlacements[this.blockedStandaloneLabelIndex] &&
      isYOrientation(orientation) &&
      this.blockedStandaloneLabelTargetAnchorX !== null
    ) {
      searchStartAnchor.x = this.blockedStandaloneLabelTargetAnchorX
    }
    return searchStartAnchor
  }

  private getWickOffsetAnchor(
    anchorPoint: Point,
    orientation: FacingDirection,
  ) {
    const direction = dir(orientation)
    return {
      x: anchorPoint.x + direction.x * WICK_CLEARANCE,
      y: anchorPoint.y + direction.y * WICK_CLEARANCE,
    }
  }

  private getSideOffsetAnchor(params: {
    anchorPoint: Point
    labelAnchorPoint: Point
    orientation: FacingDirection
    width: number
    height: number
  }) {
    const { anchorPoint, labelAnchorPoint, orientation, width, height } = params
    const chipSide = this.getChipSideForPoint(labelAnchorPoint)
    const sideClearance = this.getContainingChipSide(labelAnchorPoint)
      ? WICK_CLEARANCE
      : LABEL_SEARCH_STEP
    if (isYOrientation(orientation) && chipSide === "left") {
      return {
        x: anchorPoint.x - width / 2 - sideClearance,
        y: anchorPoint.y,
      }
    }
    if (isYOrientation(orientation) && chipSide === "right") {
      return {
        x: anchorPoint.x + width / 2 + sideClearance,
        y: anchorPoint.y,
      }
    }
    if (isXOrientation(orientation) && chipSide === "bottom") {
      return {
        x: anchorPoint.x,
        y: anchorPoint.y - height / 2 - sideClearance,
      }
    }
    if (isXOrientation(orientation) && chipSide === "top") {
      return {
        x: anchorPoint.x,
        y: anchorPoint.y + height / 2 + sideClearance,
      }
    }
    return anchorPoint
  }

  private getSearchDistanceLimit(
    label: NetLabelPlacement,
    orientation: FacingDirection,
  ) {
    const { width, height } = getDimsForOrientation({
      orientation,
      netLabelWidth: getNetLabelWidthForConnection({
        inputProblem: this.inputProblem,
        netId: label.netId,
        pinIds: label.pinIds,
        isPortOnlyLabel: this.isPortOnlyLabel(label),
      }),
      netLabelHeight: this.getNetLabelHeight(label),
    })
    const labelLength =
      orientation === "y+" || orientation === "y-" ? height : width
    return Math.min(this.maxSearchDistance, labelLength * 2)
  }

  private getLateralColumnMaxDistance(
    label: NetLabelPlacement,
    orientation: FacingDirection,
    baseAnchor: Point,
  ) {
    const availableOrientations = this.getAvailableOrientations(label)
    const isSingleVerticalOrientation =
      availableOrientations.length === 1 &&
      isYOrientation(availableOrientations[0]!)

    // A vertical rail between components may need to branch laterally and then
    // search past either connected component before it can use its required
    // orientation. Keep other labels scoped to their first connected component
    // so an orientation correction does not move a signal label across the
    // entire connection.
    const labelChipIds = new Set(
      label.pinIds
        .map((pinId) => this.pinMap[pinId]?.chipId)
        .filter((chipId): chipId is string => Boolean(chipId)),
    )
    const connectedChips = this.chipObstacleSpatialIndex.chips.filter((chip) =>
      labelChipIds.has(chip.chipId),
    )
    const firstConnectedChipId = label.pinIds
      .map((pinId) => this.pinMap[pinId]?.chipId)
      .find(Boolean)
    const firstConnectedChip = connectedChips.find(
      (chip) => chip.chipId === firstConnectedChipId,
    )
    const labelChips = isSingleVerticalOrientation
      ? connectedChips
      : firstConnectedChip
        ? [firstConnectedChip]
        : []

    if (labelChips.length > 0) {
      if (orientation === "y-") {
        return Math.max(
          0,
          ...labelChips.map((chip) => baseAnchor.y - chip.bounds.minY),
        )
      }
      if (orientation === "y+") {
        return Math.max(
          0,
          ...labelChips.map((chip) => chip.bounds.maxY - baseAnchor.y),
        )
      }
      if (orientation === "x-") {
        return Math.max(
          0,
          ...labelChips.map((chip) => baseAnchor.x - chip.bounds.minX),
        )
      }
      if (orientation === "x+") {
        return Math.max(
          0,
          ...labelChips.map((chip) => chip.bounds.maxX - baseAnchor.x),
        )
      }
    }

    return this.getSearchDistanceLimit(label, orientation)
  }

  private createCandidate(
    label: NetLabelPlacement,
    anchorPoint: Point,
    orientation: FacingDirection,
    connectorSource?: Point,
  ): CandidateLabel {
    const { width, height } = getDimsForOrientation({
      orientation,
      netLabelWidth: getNetLabelWidthForConnection({
        inputProblem: this.inputProblem,
        netId: label.netId,
        pinIds: label.pinIds,
        isPortOnlyLabel: this.isPortOnlyLabel(label),
      }),
      netLabelHeight: this.getNetLabelHeight(label),
    })
    return {
      orientation,
      anchorPoint,
      connectorSource,
      width,
      height,
      center: getCenterFromAnchor(anchorPoint, orientation, width, height),
    }
  }

  private getNetLabelHeight(label: NetLabelPlacement) {
    if (label.netId) {
      const ncHeight = this.inputProblem.netConnections.find(
        (connection) => connection.netId === label.netId,
      )?.netLabelHeight
      if (ncHeight !== undefined) return ncHeight
    }

    return this.inputProblem.netConnections.find((nc) =>
      nc.pinIds.some((pid) => label.pinIds.includes(pid)),
    )?.netLabelHeight
  }

  private getCandidateStatus(params: {
    candidate: CandidateLabel
    label: NetLabelPlacement
    labelIndex: number
    phase: CandidatePhase
  }) {
    const { candidate, label, labelIndex, phase } = params
    const bounds = getRectBounds(
      candidate.center,
      candidate.width,
      candidate.height,
    )
    const boundsStatus = this.getBoundsStatus({
      bounds,
      labelIndex,
      label,
    })
    if (boundsStatus !== "valid") {
      const canOverlapConnectedChipBoundary =
        phase === "trace-anchor" ||
        phase === "connected-rail-shift" ||
        phase === "downward-ground-rail-extension"
      if (
        !canOverlapConnectedChipBoundary ||
        boundsStatus !== "chip-collision" ||
        !this.isAcceptableConnectedChipBoundaryOverlap(
          candidate,
          label,
          bounds,
        ) ||
        (phase === "connected-rail-shift" &&
          !this.staysOutsideConnectedPinRow({ candidate, label, bounds }))
      ) {
        return boundsStatus
      }

      const nonChipBoundsStatus = this.getBoundsStatus({
        bounds,
        labelIndex,
        label,
        ignoreChipCollisions: true,
      })
      if (nonChipBoundsStatus !== "valid") return nonChipBoundsStatus
    }

    const connectorTrace = this.getCandidateConnectorTrace(
      label,
      {
        anchorPoint: candidate.anchorPoint,
        connectorSource:
          phase === "lateral-shift" ? candidate.connectorSource : undefined,
        connectorTracePath: candidate.connectorTracePath,
        orientation: candidate.orientation,
        phase,
      },
      labelIndex,
    )

    if (
      !candidate.connectorTracePath &&
      this.doesTracePathPassThroughForeignPin(connectorTrace, label)
    ) {
      const detourTrace = this.findForeignPinAvoidanceConnectorTrace({
        candidate,
        label,
        labelIndex,
        phase,
      })
      if (!detourTrace) {
        return "pin-collision"
      }
      candidate.connectorTracePath = detourTrace
      return "valid"
    }

    return this.getConnectorTraceStatus(connectorTrace, label, labelIndex)
  }

  private getConnectorTraceStatus(
    connectorTrace: Point[],
    label: NetLabelPlacement,
    labelIndex: number,
    foreignPins?: (InputPin & { chipId: string })[],
  ): CandidateStatus {
    if (this.obstacleIndex.doesTracePathCrossChip(connectorTrace)) {
      return "chip-collision"
    }

    if (
      this.doesTracePathPassThroughForeignPin(
        connectorTrace,
        label,
        foreignPins,
      )
    ) {
      return "pin-collision"
    }

    for (const textBox of this.inputProblem.textBoxes ?? []) {
      if (
        tracePathIntersectsBounds(connectorTrace, getTextBoxBounds(textBox))
      ) {
        return "text-collision"
      }
    }

    const nearbyLabelIndices = this.includeHorizontalConstraintMismatches(
      this.obstacleIndex.getLabelIndicesNearTracePath(connectorTrace),
      this.isGroundLabel(label),
    )
    for (const i of nearbyLabelIndices) {
      if (i === labelIndex) continue
      if (this.shouldIgnorePendingCrowdedLabel(labelIndex, i)) continue
      const otherLabel = this.outputNetLabelPlacements[i]!
      if (
        tracePathIntersectsBounds(
          connectorTrace,
          this.getLabelBoundsForCollisionWithGround(otherLabel, label),
        )
      ) {
        return "netlabel-collision"
      }
    }

    return "valid"
  }

  private findForeignPinAvoidanceConnectorTrace(params: {
    candidate: CandidateLabel
    label: NetLabelPlacement
    labelIndex: number
    phase: CandidatePhase
  }): Point[] | null {
    const { candidate, label, labelIndex, phase } = params
    const source =
      phase === "lateral-shift" && candidate.connectorSource
        ? candidate.connectorSource
        : label.anchorPoint
    const target = candidate.anchorPoint
    const orientation = candidate.orientation
    const orientDir = dir(orientation)

    // Foreign-pin avoidance detours are intended for local pin clearance,
    // not rescuing multi-unit cross-schematic connector runs.
    const MAX_FOREIGN_PIN_DETOUR_MANHATTAN = 3.0
    if (
      Math.abs(target.x - source.x) + Math.abs(target.y - source.y) >
      MAX_FOREIGN_PIN_DETOUR_MANHATTAN + EPS
    ) {
      return null
    }

    const candidatePaths: Point[][] = []

    if (isYOrientation(orientation)) {
      const dx = target.x - source.x
      const dy = target.y - source.y
      if (Math.abs(dx) <= EPS) return null

      const bendYs: number[] = []
      const sameDirDist = dy * orientDir.y
      if (sameDirDist >= LABEL_SEARCH_STEP * 2 - EPS) {
        for (
          let step = LABEL_SEARCH_STEP;
          step <= sameDirDist - LABEL_SEARCH_STEP + EPS;
          step += LABEL_SEARCH_STEP
        ) {
          bendYs.push(source.y + orientDir.y * step)
        }
      }
      if (bendYs.length === 0) {
        bendYs.push(
          source.y + orientDir.y * LABEL_SEARCH_STEP,
          source.y + orientDir.y * (LABEL_SEARCH_STEP * 2),
        )
      }

      const stepDirX = dx > 0 ? 1 : -1
      const absDx = Math.abs(dx)
      const kickDists = [
        LABEL_SEARCH_STEP * 2,
        LABEL_SEARCH_STEP,
        LABEL_SEARCH_STEP * 3,
        LABEL_SEARCH_STEP * 4,
      ].filter((d) => d < absDx - EPS)

      for (const bendY of bendYs) {
        for (const kickDist of kickDists) {
          const kickX = source.x + stepDirX * kickDist
          candidatePaths.push(
            simplifyOrthogonalPath([
              source,
              { x: kickX, y: source.y },
              { x: kickX, y: bendY },
              { x: target.x, y: bendY },
              target,
            ]),
          )
        }
      }
      for (const bendY of bendYs) {
        candidatePaths.push(
          simplifyOrthogonalPath([
            source,
            { x: source.x, y: bendY },
            { x: target.x, y: bendY },
            target,
          ]),
        )
      }
    } else if (isXOrientation(orientation)) {
      const dx = target.x - source.x
      const dy = target.y - source.y
      if (Math.abs(dy) <= EPS) return null

      const bendXs: number[] = []
      const sameDirDist = dx * orientDir.x
      if (sameDirDist >= LABEL_SEARCH_STEP * 2 - EPS) {
        for (
          let step = LABEL_SEARCH_STEP;
          step <= sameDirDist - LABEL_SEARCH_STEP + EPS;
          step += LABEL_SEARCH_STEP
        ) {
          bendXs.push(source.x + orientDir.x * step)
        }
      }
      if (bendXs.length === 0) {
        bendXs.push(
          source.x + orientDir.x * LABEL_SEARCH_STEP,
          source.x + orientDir.x * (LABEL_SEARCH_STEP * 2),
        )
      }

      const stepDirY = dy > 0 ? 1 : -1
      const absDy = Math.abs(dy)
      const kickDists = [
        LABEL_SEARCH_STEP * 2,
        LABEL_SEARCH_STEP,
        LABEL_SEARCH_STEP * 3,
        LABEL_SEARCH_STEP * 4,
      ].filter((d) => d < absDy - EPS)

      for (const bendX of bendXs) {
        for (const kickDist of kickDists) {
          const kickY = source.y + stepDirY * kickDist
          candidatePaths.push(
            simplifyOrthogonalPath([
              source,
              { x: source.x, y: kickY },
              { x: bendX, y: kickY },
              { x: bendX, y: target.y },
              target,
            ]),
          )
        }
      }
      for (const bendX of bendXs) {
        candidatePaths.push(
          simplifyOrthogonalPath([
            source,
            { x: bendX, y: source.y },
            { x: bendX, y: target.y },
            target,
          ]),
        )
      }
    }

    if (candidatePaths.length === 0) return null

    // Compute the union bounding box of all candidate detour paths once and
    // pre-filter foreign pins and foreign trace segments to this local region.
    let boxMinX = Infinity
    let boxMaxX = -Infinity
    let boxMinY = Infinity
    let boxMaxY = -Infinity
    for (const path of candidatePaths) {
      for (const pt of path) {
        if (pt.x < boxMinX) boxMinX = pt.x
        if (pt.x > boxMaxX) boxMaxX = pt.x
        if (pt.y < boxMinY) boxMinY = pt.y
        if (pt.y > boxMaxY) boxMaxY = pt.y
      }
    }
    const localMargin = LABEL_SEARCH_STEP + EPS
    const pMinX = boxMinX - localMargin
    const pMaxX = boxMaxX + localMargin
    const pMinY = boxMinY - localMargin
    const pMaxY = boxMaxY + localMargin

    const allForeignPins = this.getForeignPinsForLabel(label)
    const localForeignPins: (InputPin & { chipId: string })[] = []
    for (const pin of allForeignPins) {
      if (
        pin.x >= pMinX &&
        pin.x <= pMaxX &&
        pin.y >= pMinY &&
        pin.y <= pMaxY
      ) {
        localForeignPins.push(pin)
      }
    }

    const localForeignVertSegs: { x: number; minY: number; maxY: number }[] = []
    const localForeignHorizSegs: { y: number; minX: number; maxX: number }[] =
      []
    for (const trace of this.traces) {
      if (trace.globalConnNetId === label.globalConnNetId) continue
      const other = trace.tracePath
      for (let j = 0; j < other.length - 1; j++) {
        const b1 = other[j]!
        const b2 = other[j + 1]!
        if (Math.abs(b1.x - b2.x) <= EPS) {
          if (b1.x < pMinX || b1.x > pMaxX) continue
          const minY = Math.min(b1.y, b2.y)
          const maxY = Math.max(b1.y, b2.y)
          if (maxY < pMinY || minY > pMaxY) continue
          localForeignVertSegs.push({ x: b1.x, minY, maxY })
        } else if (Math.abs(b1.y - b2.y) <= EPS) {
          if (b1.y < pMinY || b1.y > pMaxY) continue
          const minX = Math.min(b1.x, b2.x)
          const maxX = Math.max(b1.x, b2.x)
          if (maxX < pMinX || minX > pMaxX) continue
          localForeignHorizSegs.push({ y: b1.y, minX, maxX })
        }
      }
    }

    let fallbackPath: Point[] | null = null
    for (const path of candidatePaths) {
      if (
        this.getConnectorTraceStatus(
          path,
          label,
          labelIndex,
          localForeignPins,
        ) !== "valid"
      ) {
        continue
      }
      if (
        this.doesTracePathCollinearlyOverlapSegments(
          path,
          localForeignVertSegs,
          localForeignHorizSegs,
        )
      ) {
        continue
      }
      if (
        !this.isDetourTooCloseToLocalForeignTraceOrPin(
          path,
          localForeignPins,
          localForeignVertSegs,
          localForeignHorizSegs,
          LABEL_SEARCH_STEP - EPS,
          LABEL_SEARCH_STEP - EPS,
        )
      ) {
        return path
      }
      if (!fallbackPath) {
        fallbackPath = path
      }
    }

    return fallbackPath
  }

  private doesTracePathCollinearlyOverlapSegments(
    tracePath: Point[],
    vertSegs: { x: number; minY: number; maxY: number }[],
    horizSegs: { y: number; minX: number; maxX: number }[],
  ): boolean {
    for (let i = 0; i < tracePath.length - 1; i++) {
      const a1 = tracePath[i]!
      const a2 = tracePath[i + 1]!
      if (Math.abs(a1.x - a2.x) <= EPS) {
        const aMinY = Math.min(a1.y, a2.y)
        const aMaxY = Math.max(a1.y, a2.y)
        for (const seg of vertSegs) {
          if (
            Math.abs(a1.x - seg.x) <= EPS &&
            rangesOverlap(aMinY, aMaxY, seg.minY, seg.maxY)
          ) {
            return true
          }
        }
      } else if (Math.abs(a1.y - a2.y) <= EPS) {
        const aMinX = Math.min(a1.x, a2.x)
        const aMaxX = Math.max(a1.x, a2.x)
        for (const seg of horizSegs) {
          if (
            Math.abs(a1.y - seg.y) <= EPS &&
            rangesOverlap(aMinX, aMaxX, seg.minX, seg.maxX)
          ) {
            return true
          }
        }
      }
    }
    return false
  }

  private isDetourTooCloseToLocalForeignTraceOrPin(
    tracePath: Point[],
    localForeignPins: (InputPin & { chipId: string })[],
    vertSegs: { x: number; minY: number; maxY: number }[],
    horizSegs: { y: number; minX: number; maxX: number }[],
    minPinClearance: number,
    minTraceClearance: number = minPinClearance,
  ): boolean {
    const minPinClearanceSq = minPinClearance * minPinClearance
    for (let i = 0; i < tracePath.length - 1; i++) {
      const a1 = tracePath[i]!
      const a2 = tracePath[i + 1]!
      // Skip clearance check on the initial stub leaving the source pin against nearby pins/traces
      // except foreign pin collision (already checked above).
      if (i > 0 && localForeignPins.length > 0) {
        const segMinX = Math.min(a1.x, a2.x) - minPinClearance
        const segMaxX = Math.max(a1.x, a2.x) + minPinClearance
        const segMinY = Math.min(a1.y, a2.y) - minPinClearance
        const segMaxY = Math.max(a1.y, a2.y) + minPinClearance
        const dx = a2.x - a1.x
        const dy = a2.y - a1.y
        const lenSq = dx * dx + dy * dy
        for (const pin of localForeignPins) {
          if (
            pin.x < segMinX ||
            pin.x > segMaxX ||
            pin.y < segMinY ||
            pin.y > segMaxY
          ) {
            continue
          }
          const t =
            lenSq <= EPS * EPS
              ? 0
              : Math.max(
                  0,
                  Math.min(
                    1,
                    ((pin.x - a1.x) * dx + (pin.y - a1.y) * dy) / lenSq,
                  ),
                )
          const px = pin.x - (a1.x + t * dx)
          const py = pin.y - (a1.y + t * dy)
          if (px * px + py * py < minPinClearanceSq) return true
        }
      }
      if (Math.abs(a1.x - a2.x) <= EPS) {
        const aMinY = Math.min(a1.y, a2.y)
        const aMaxY = Math.max(a1.y, a2.y)
        for (const seg of vertSegs) {
          if (
            Math.abs(a1.x - seg.x) < minTraceClearance &&
            rangesOverlap(aMinY, aMaxY, seg.minY, seg.maxY)
          ) {
            return true
          }
        }
      } else if (Math.abs(a1.y - a2.y) <= EPS) {
        const aMinX = Math.min(a1.x, a2.x)
        const aMaxX = Math.max(a1.x, a2.x)
        for (const seg of horizSegs) {
          if (
            Math.abs(a1.y - seg.y) < minTraceClearance &&
            rangesOverlap(aMinX, aMaxX, seg.minX, seg.maxX)
          ) {
            return true
          }
        }
      }
    }
    return false
  }

  private getForeignPinsForLabel(
    label: NetLabelPlacement,
  ): (InputPin & { chipId: string })[] {
    if (
      this.cachedForeignPinsLabel === label &&
      this.cachedForeignPinsTraceCount === this.traces.length
    ) {
      return this.cachedForeignPins
    }
    const sameNetPinIds = new Set<string>(label.pinIds)
    if (label.netId) {
      for (const netConn of this.inputProblem.netConnections) {
        if (netConn.netId === label.netId) {
          for (const pinId of netConn.pinIds) sameNetPinIds.add(pinId)
        }
      }
    }
    for (const trace of this.traces) {
      if (trace.globalConnNetId !== label.globalConnNetId) continue
      for (const pinId of trace.pinIds ?? []) sameNetPinIds.add(pinId)
      for (const pin of trace.pins) sameNetPinIds.add(pin.pinId)
    }
    const foreignPins: (InputPin & { chipId: string })[] = []
    for (const pin of this.allPins) {
      if (!sameNetPinIds.has(pin.pinId)) foreignPins.push(pin)
    }
    this.cachedForeignPinsLabel = label
    this.cachedForeignPinsTraceCount = this.traces.length
    this.cachedForeignPins = foreignPins
    return foreignPins
  }

  private doesTracePathPassThroughForeignPin(
    tracePath: Point[],
    label: NetLabelPlacement,
    foreignPins?: (InputPin & { chipId: string })[],
  ): boolean {
    if (tracePath.length < 2) return false
    const pins = foreignPins ?? this.getForeignPinsForLabel(label)
    if (pins.length === 0) return false

    let minX = tracePath[0]!.x
    let maxX = minX
    let minY = tracePath[0]!.y
    let maxY = minY
    for (let i = 1; i < tracePath.length; i++) {
      const pt = tracePath[i]!
      if (pt.x < minX) minX = pt.x
      if (pt.x > maxX) maxX = pt.x
      if (pt.y < minY) minY = pt.y
      if (pt.y > maxY) maxY = pt.y
    }
    const bMinX = minX - EPS
    const bMaxX = maxX + EPS
    const bMinY = minY - EPS
    const bMaxY = maxY + EPS
    const epsSq = EPS * EPS

    for (const pin of pins) {
      if (pin.x < bMinX || pin.x > bMaxX || pin.y < bMinY || pin.y > bMaxY) {
        continue
      }
      for (let i = 0; i < tracePath.length - 1; i++) {
        const a = tracePath[i]!
        const b = tracePath[i + 1]!
        const dx = b.x - a.x
        const dy = b.y - a.y
        const lenSq = dx * dx + dy * dy
        if (lenSq <= epsSq) {
          const px = pin.x - a.x
          const py = pin.y - a.y
          if (px * px + py * py <= epsSq) return true
          continue
        }
        const t = Math.max(
          0,
          Math.min(1, ((pin.x - a.x) * dx + (pin.y - a.y) * dy) / lenSq),
        )
        const px = pin.x - (a.x + t * dx)
        const py = pin.y - (a.y + t * dy)
        if (px * px + py * py <= epsSq) {
          return true
        }
      }
    }
    return false
  }

  private isAcceptableConnectedChipBoundaryOverlap(
    candidate: CandidateLabel,
    label: NetLabelPlacement,
    bounds: Bounds,
  ) {
    const collidingChips =
      this.chipObstacleSpatialIndex.getChipsInBounds(bounds)
    if (collidingChips.length === 0) return false

    const labelChipIds = new Set(
      label.pinIds
        .map((pinId) => this.pinMap[pinId]?.chipId)
        .filter((chipId): chipId is string => Boolean(chipId)),
    )

    return collidingChips.every((chip) => {
      if (!labelChipIds.has(chip.chipId)) return false

      const { anchorPoint, orientation } = candidate
      const chipBounds = chip.bounds
      if (isYOrientation(orientation)) {
        return (
          anchorPoint.x < chipBounds.minX - EPS ||
          anchorPoint.x > chipBounds.maxX + EPS
        )
      }
      return (
        anchorPoint.y < chipBounds.minY - EPS ||
        anchorPoint.y > chipBounds.maxY + EPS
      )
    })
  }

  private staysOutsideConnectedPinRow(params: {
    candidate: CandidateLabel
    label: NetLabelPlacement
    bounds: Bounds
  }) {
    const { candidate, label, bounds } = params
    const pin = this.pinMap[label.pinIds[0]!]
    if (!pin || !isYOrientation(candidate.orientation)) return false
    if (candidate.anchorPoint.x < pin.x) {
      return bounds.maxX <= pin.x + CONNECTED_PIN_ROW_OVERLAP_TOLERANCE + EPS
    }
    return bounds.minX >= pin.x - CONNECTED_PIN_ROW_OVERLAP_TOLERANCE - EPS
  }

  private getBoundsStatus(candidateBoundsCheck: {
    bounds: Bounds
    labelIndex: number
    label: NetLabelPlacement
    ignoreChipCollisions?: boolean
  }): CandidateStatus {
    const { bounds, labelIndex, label, ignoreChipCollisions } =
      candidateBoundsCheck

    if (!ignoreChipCollisions) {
      if (this.chipObstacleSpatialIndex.getChipsInBounds(bounds).length > 0) {
        return "chip-collision"
      }
      if (this.sharesChipBoundary(bounds)) {
        return "chip-collision"
      }
    }
    if (rectIntersectsAnyTextBox(bounds, this.inputProblem)) {
      return "text-collision"
    }
    if (
      this.obstacleIndex.doesTraceCrossBoundsInterior(bounds) ||
      // A placed label's connector must stay clear even along the new label's
      // edge; otherwise collision cleanup adds a jog to that short connector.
      this.obstacleIndex
        .getTraceSegmentsInBounds(bounds)
        .some(
          ({ trace, start, end }) =>
            this.netLabelConnectorTraceIds.has(trace.mspPairId) &&
            trace.globalConnNetId !== label.globalConnNetId &&
            tracePathIntersectsBounds([start, end], bounds),
        )
    ) {
      return "trace-collision"
    }
    if (this.isTraceTooCloseToLabel(bounds, label)) {
      return "trace-clearance-violation"
    }
    if (this.intersectsAnyOtherNetLabel(bounds, labelIndex, label)) {
      return "netlabel-collision"
    }
    return "valid"
  }

  private isTraceTooCloseToLabel(bounds: Bounds, label: NetLabelPlacement) {
    if (!this.shouldCheckTraceClearanceForLabel(label)) return false

    const clearanceBounds = this.getLabelTraceClearanceBounds(bounds)
    return this.obstacleIndex.doesTraceIntersectBounds({
      bounds: clearanceBounds,
      excludedGlobalConnNetId: label.globalConnNetId,
    })
  }

  private getLabelTraceClearanceBounds(bounds: Bounds): Bounds {
    return {
      minX: bounds.minX - LABEL_TRACE_CLEARANCE,
      minY: bounds.minY - LABEL_TRACE_CLEARANCE,
      maxX: bounds.maxX + LABEL_TRACE_CLEARANCE,
      maxY: bounds.maxY + LABEL_TRACE_CLEARANCE,
    }
  }

  private shouldCheckTraceClearanceForLabel(label: NetLabelPlacement) {
    if (!this.isPortOnlyLabel(label)) return false
    if (!this.hasRoutedLabelOnSameNet(label)) return false

    const orientations = this.getAvailableOrientations(label)
    return orientations.length === 1
  }

  private hasRoutedLabelOnSameNet(label: NetLabelPlacement) {
    for (const otherLabel of this.outputNetLabelPlacements) {
      if (otherLabel.globalConnNetId !== label.globalConnNetId) continue
      if (otherLabel.mspConnectionPairIds.length > 0) return true
    }

    return false
  }

  private isOutwardHorizontalFallback(label: NetLabelPlacement) {
    const chipSide = this.getChipSideForPoint(label.anchorPoint)
    return (
      (chipSide === "left" && label.orientation === "x-") ||
      (chipSide === "right" && label.orientation === "x+")
    )
  }

  private canPlaceVerticalLabelOnHostRail({
    candidate,
    label,
    orientation,
  }: {
    candidate: CandidateLabel
    label: NetLabelPlacement
    orientation: FacingDirection
  }) {
    // The rail end can sit on any pairwise trace of the continuous rail, not
    // only on the trace that originally hosted the label.
    const { railTraceIds } = this.getTraceAnchorCandidates(label, orientation)
    const isOnHostRail = [...railTraceIds].some((traceId) => {
      const trace = this.traceMap[traceId]
      return (
        trace && tracePathContainsPoint(trace.tracePath, candidate.anchorPoint)
      )
    })
    if (!isOnHostRail) return false

    const hostPin = this.pinMap[label.pinIds[0]!]
    if (!hostPin) return false
    if (
      label.pinIds.some(
        (pinId) => this.pinMap[pinId]?.chipId !== hostPin.chipId,
      )
    ) {
      return false
    }

    const chip = this.chipObstacleSpatialIndex.chips.find(
      (chip) => chip.chipId === hostPin.chipId,
    )
    if (!chip) return false

    const labelBounds = getRectBounds(
      candidate.center,
      candidate.width,
      candidate.height,
    )
    if (
      labelBounds.minY < chip.bounds.minY - EPS ||
      labelBounds.maxY > chip.bounds.maxY + EPS
    ) {
      return false
    }

    if (
      candidate.anchorPoint.x >= chip.bounds.minX - EPS &&
      candidate.anchorPoint.x <= chip.bounds.maxX + EPS
    ) {
      return false
    }

    // Only pins on the rail's side of the component can be covered by a label
    // placed beside that side.
    return chip.pins.every(
      (pin) =>
        Math.abs(pin.x - hostPin.x) > EPS ||
        label.pinIds.includes(pin.pinId) ||
        pin.y <= labelBounds.minY + EPS ||
        pin.y >= labelBounds.maxY - EPS,
    )
  }

  private getTextBlockedMultiPinRailTraces(
    label: NetLabelPlacement,
    orientation: FacingDirection,
  ) {
    if (!isYOrientation(orientation)) return null
    const componentId = this.pinMap[label.pinIds[0]!]?.chipId
    const localTraces = Object.values(this.traceMap).filter(
      (trace) =>
        trace.globalConnNetId === label.globalConnNetId &&
        trace.pins.every((pin) => pin.chipId === componentId),
    )
    const connectedPinIds = new Set(label.pinIds)
    const connectedTraces = new Set<SolvedTracePath>()
    for (let changed = true; changed; ) {
      changed = false
      for (const trace of localTraces) {
        if (connectedTraces.has(trace)) continue
        if (!trace.pinIds.some((pinId) => connectedPinIds.has(pinId))) continue
        connectedTraces.add(trace)
        for (const pinId of trace.pinIds) connectedPinIds.add(pinId)
        changed = true
      }
    }
    if (
      connectedPinIds.size < 3 ||
      (connectedPinIds.size === 3 && !this.hasPortOnlyLabelOnSameNet(label))
    ) {
      return null
    }

    const pins = [...connectedPinIds].map((pinId) => this.pinMap[pinId]!)
    const direction = dir(orientation)
    const pinX = pins[0]!.x
    if (pins.some((pin) => Math.abs(pin.x - pinX) > EPS)) return null
    const sidePins = this.inputProblem.chips
      .find((chip) => chip.chipId === componentId)!
      .pins.filter((pin) => Math.abs(pin.x - pinX) <= EPS)
    const minY = Math.min(...pins.map((pin) => pin.y))
    const maxY = Math.max(...pins.map((pin) => pin.y))
    if (
      sidePins.some(
        (pin) =>
          pin.y >= minY - EPS &&
          pin.y <= maxY + EPS &&
          !connectedPinIds.has(pin.pinId),
      ) ||
      (orientation === "y-" &&
        minY > Math.min(...sidePins.map((pin) => pin.y)) + EPS) ||
      (orientation === "y+" &&
        maxY < Math.max(...sidePins.map((pin) => pin.y)) - EPS)
    ) {
      return null
    }
    const outerPinPosition = Math.max(
      ...pins.map((pin) => pin.x * direction.x + pin.y * direction.y),
    )
    const blockedByText = (this.inputProblem.textBoxes ?? []).some(
      (textBox) =>
        textBox.chipId === componentId &&
        textBox.center.x * direction.x + textBox.center.y * direction.y >
          outerPinPosition + EPS,
    )
    return blockedByText ? [...connectedTraces] : null
  }

  private findValidNearbyRailCandidate(
    label: NetLabelPlacement,
    orientation: FacingDirection,
    labelIndex: number,
    localTraces: SolvedTracePath[],
  ) {
    if (!isYOrientation(orientation)) return null
    const direction = dir(orientation)
    const connectorY = [
      ...new Set(localTraces.flatMap((trace) => trace.pinIds)),
    ]
      .map((pinId) => this.pinMap[pinId]!)
      .sort((a, b) => b.y * direction.y - a.y * direction.y)[0]?.y
    if (connectorY === undefined) return null

    const pinX = this.pinMap[label.pinIds[0]!]!.x
    const railXs = [
      ...new Set(
        localTraces.flatMap((trace) => trace.tracePath.map((point) => point.x)),
      ),
    ]
      .filter((x) => Math.abs(x - pinX) > EPS)
      .sort((a, b) => Math.abs(a - pinX) - Math.abs(b - pinX))

    for (const x of railXs) {
      const connectorSource = { x, y: connectorY }
      if (
        !Object.values(this.traceMap).some(
          (trace) =>
            trace.globalConnNetId === label.globalConnNetId &&
            tracePathContainsPoint(trace.tracePath, connectorSource),
        )
      ) {
        continue
      }
      const candidate = this.findValidCandidateInShiftColumn({
        label,
        labelIndex,
        orientation,
        direction,
        baseAnchor: connectorSource,
        maxSearchDistance: this.getSearchDistanceLimit(label, orientation),
        outwardDistance: 0,
        phase: "connected-rail-shift",
        stopOnTraceCollision: false,
        connectorSource,
        startDistance: 0,
      })
      if (candidate) return candidate
    }
    return null
  }

  private hasPortOnlyLabelOnSameNet(label: NetLabelPlacement) {
    return this.outputNetLabelPlacements.some(
      (otherLabel) =>
        otherLabel !== label &&
        otherLabel.globalConnNetId === label.globalConnNetId &&
        this.isPortOnlyLabel(otherLabel),
    )
  }

  private hasOppositeVerticalRailOnSameChipSide(
    label: NetLabelPlacement,
    orientation: "y+" | "y-",
  ) {
    const currentConnection = this.inputProblem.netConnections.find(
      (connection) => connection.netId === label.netId,
    )
    if (!currentConnection) return false

    const currentSide =
      this.getSingleChipSideForNetConnection(currentConnection)
    if (!currentSide) return false

    const oppositeOrientation = orientation === "y+" ? "y-" : "y+"
    return this.inputProblem.netConnections.some((connection) => {
      if (connection === currentConnection || connection.pinIds.length < 2) {
        return false
      }
      const availableOrientations =
        this.inputProblem.availableNetLabelOrientations[connection.netId] ?? []
      if (
        availableOrientations.length !== 1 ||
        availableOrientations[0] !== oppositeOrientation
      ) {
        return false
      }

      const connectionSide = this.getSingleChipSideForNetConnection(connection)
      return (
        connectionSide?.chipId === currentSide.chipId &&
        connectionSide.side === currentSide.side
      )
    })
  }

  private getSingleChipSideForNetConnection(
    connection: InputNetConnection,
  ): { chipId: string; side: "left" | "right" } | null {
    if (connection.pinIds.length < 2) return null

    const pins = connection.pinIds.map((pinId) => this.pinMap[pinId])
    if (pins.some((pin) => !pin)) return null
    const chipIds = new Set(pins.map((pin) => pin!.chipId))
    if (chipIds.size !== 1) return null

    const chipId = pins[0]!.chipId
    const chip = this.chipObstacleSpatialIndex.chips.find(
      (candidate) => candidate.chipId === chipId,
    )
    if (!chip) return null

    const sides = new Set(
      pins.map((pin) => {
        if (Math.abs(pin!.x - chip.bounds.minX) <= EPS) return "left"
        if (Math.abs(pin!.x - chip.bounds.maxX) <= EPS) return "right"
        return null
      }),
    )
    if (sides.size !== 1 || sides.has(null)) return null

    return {
      chipId,
      side: [...sides][0] as "left" | "right",
    }
  }

  private isPortOnlyLabel(label: NetLabelPlacement) {
    return label.mspConnectionPairIds.length === 0
  }

  private getNetConnectionForLabel(label: NetLabelPlacement) {
    return label.netId
      ? this.inputProblem.netConnections.find(
          (connection) => connection.netId === label.netId,
        )
      : this.inputProblem.netConnections.find((connection) =>
          connection.pinIds.some((pinId) => label.pinIds.includes(pinId)),
        )
  }

  private isGroundLabel(label: NetLabelPlacement) {
    return this.getNetConnectionForLabel(label)?.isGround === true
  }

  /**
   * A vertical-only input stores its text extent in netLabelHeight. If its
   * initial port-only placement is horizontal, use that extent for collision
   * checks without changing the placement dimensions returned by the solver.
   */
  private getHorizontalConstraintMismatchBounds(label: NetLabelPlacement) {
    if (!this.isPortOnlyLabel(label)) return null
    if (label.orientation !== "x+" && label.orientation !== "x-") return null

    const effectiveNetId = label.netId ?? label.globalConnNetId
    const orientations =
      this.inputProblem.availableNetLabelOrientations[effectiveNetId] ?? []
    if (
      orientations.length === 0 ||
      orientations.some((orientation) => !isYOrientation(orientation))
    ) {
      return null
    }

    const renderedWidth = this.getNetConnectionForLabel(label)?.netLabelHeight
    if (
      renderedWidth === undefined ||
      renderedWidth <= label.width + label.height + EPS
    ) {
      return null
    }

    const placementBaseCenter = getCenterFromAnchor(
      label.anchorPoint,
      label.orientation,
      label.width,
      label.height,
    )
    const renderedBaseCenter = getCenterFromAnchor(
      label.anchorPoint,
      label.orientation,
      renderedWidth,
      label.height,
    )
    return getRectBounds(
      {
        x: renderedBaseCenter.x + label.center.x - placementBaseCenter.x,
        y: renderedBaseCenter.y + label.center.y - placementBaseCenter.y,
      },
      renderedWidth,
      label.height,
    )
  }

  private includeHorizontalConstraintMismatches(
    labelIndices: number[],
    include: boolean,
  ) {
    if (!include) return [...labelIndices].sort((a, b) => a - b)

    const result = new Set(labelIndices)
    for (let index = 0; index < this.outputNetLabelPlacements.length; index++) {
      if (
        this.getHorizontalConstraintMismatchBounds(
          this.outputNetLabelPlacements[index]!,
        )
      ) {
        result.add(index)
      }
    }
    return [...result].sort((a, b) => a - b)
  }

  private getLabelBoundsForCollisionWithGround(
    label: NetLabelPlacement,
    currentLabel: NetLabelPlacement,
  ) {
    if (this.isGroundLabel(currentLabel)) {
      const adjustedBounds = this.getHorizontalConstraintMismatchBounds(label)
      if (adjustedBounds) return adjustedBounds
    }
    return getRectBounds(label.center, label.width, label.height)
  }

  private shouldIgnorePendingCrowdedLabel(
    labelIndex: number,
    otherLabelIndex: number,
  ) {
    return (
      this.crowdedPortOnlyLabelIndices.has(labelIndex) &&
      this.crowdedPortOnlyLabelIndices.has(otherLabelIndex) &&
      this.queuedLabelIndices.includes(otherLabelIndex)
    )
  }

  private intersectsAnyOtherNetLabel(
    bounds: Bounds,
    labelIndex: number,
    currentLabel: NetLabelPlacement,
  ) {
    const searchBounds = {
      minX: bounds.minX - LABEL_SEARCH_STEP,
      minY: bounds.minY - LABEL_SEARCH_STEP,
      maxX: bounds.maxX + LABEL_SEARCH_STEP,
      maxY: bounds.maxY + LABEL_SEARCH_STEP,
    }
    const nearbyLabelIndices = this.includeHorizontalConstraintMismatches(
      this.obstacleIndex.getLabelIndicesInBounds(searchBounds),
      this.isGroundLabel(currentLabel),
    )

    for (const i of nearbyLabelIndices) {
      if (i === labelIndex) continue
      if (this.shouldIgnorePendingCrowdedLabel(labelIndex, i)) continue
      const label = this.outputNetLabelPlacements[i]!
      const otherBounds = this.getLabelBoundsForCollisionWithGround(
        label,
        currentLabel,
      )
      if (
        i === this.blockedStandaloneLabelIndex &&
        isYOrientation(label.orientation)
      ) {
        // Keep later labels one search step away from the blocked label.
        otherBounds.minX -= LABEL_SEARCH_STEP
        otherBounds.maxX += LABEL_SEARCH_STEP
      }
      if (rectsOverlap(bounds, otherBounds)) return true
    }
    return false
  }

  private sharesChipBoundary(bounds: Bounds) {
    const boundarySearchBounds = {
      minX: bounds.minX - WICK_CLEARANCE - EPS,
      minY: bounds.minY - WICK_CLEARANCE - EPS,
      maxX: bounds.maxX + WICK_CLEARANCE + EPS,
      maxY: bounds.maxY + WICK_CLEARANCE + EPS,
    }
    const nearbyChips =
      this.chipObstacleSpatialIndex.getChipsInBounds(boundarySearchBounds)

    for (const chip of nearbyChips) {
      const chipBounds = chip.bounds
      const adjacentToVerticalSide =
        Math.abs(bounds.minX - chipBounds.maxX) <= WICK_CLEARANCE + EPS ||
        Math.abs(bounds.maxX - chipBounds.minX) <= WICK_CLEARANCE + EPS
      const adjacentToHorizontalSide =
        Math.abs(bounds.minY - chipBounds.maxY) <= WICK_CLEARANCE + EPS ||
        Math.abs(bounds.maxY - chipBounds.minY) <= WICK_CLEARANCE + EPS

      if (
        adjacentToVerticalSide &&
        rangesOverlap(
          bounds.minY,
          bounds.maxY,
          chipBounds.minY,
          chipBounds.maxY,
        )
      ) {
        return true
      }
      if (
        adjacentToHorizontalSide &&
        rangesOverlap(
          bounds.minX,
          bounds.maxX,
          chipBounds.minX,
          chipBounds.maxX,
        )
      ) {
        return true
      }
    }

    return false
  }

  private getChipSideForPoint(point: Point) {
    const containingSide = this.getContainingChipSide(point)
    if (containingSide) return containingSide

    const side = this.getOutsideChipSide(point)
    if (side) return side

    return this.getNearestChipSide(point)
  }

  private getPerpendicularOutwardDirection(
    point: Point,
    orientation: FacingDirection,
  ) {
    const chipSide = this.getChipSideForPoint(point)
    if (isYOrientation(orientation) && chipSide === "left") {
      return { x: -1, y: 0 }
    }
    if (isYOrientation(orientation) && chipSide === "right") {
      return { x: 1, y: 0 }
    }
    if (isXOrientation(orientation) && chipSide === "bottom") {
      return { x: 0, y: -1 }
    }
    if (isXOrientation(orientation) && chipSide === "top") {
      return { x: 0, y: 1 }
    }
    return { x: 0, y: 0 }
  }

  private getChipOutwardDirection(point: Point) {
    switch (this.getChipSideForPoint(point)) {
      case "left":
        return { x: -1, y: 0 }
      case "right":
        return { x: 1, y: 0 }
      case "bottom":
        return { x: 0, y: -1 }
      case "top":
        return { x: 0, y: 1 }
      default:
        return { x: 0, y: 0 }
    }
  }

  private getContainingChipSide(point: Point) {
    let nearestSide: ChipSide | null = null
    let nearestDistance = Number.POSITIVE_INFINITY

    for (const chip of this.chipObstacleSpatialIndex.chips) {
      const bounds = chip.bounds
      if (
        point.x < bounds.minX - EPS ||
        point.x > bounds.maxX + EPS ||
        point.y < bounds.minY - EPS ||
        point.y > bounds.maxY + EPS
      ) {
        continue
      }

      for (const [side, distance] of getSideDistances(point, bounds)) {
        if (distance < nearestDistance) {
          nearestSide = side
          nearestDistance = distance
        }
      }
    }

    return nearestSide
  }

  private getOutsideChipSide(point: Point) {
    let nearestSide: ChipSide | null = null
    let nearestDistanceSq = Number.POSITIVE_INFINITY

    for (const chip of this.chipObstacleSpatialIndex.chips) {
      const bounds = chip.bounds
      const dx =
        point.x < bounds.minX - EPS
          ? bounds.minX - point.x
          : point.x > bounds.maxX + EPS
            ? point.x - bounds.maxX
            : 0
      const dy =
        point.y < bounds.minY - EPS
          ? bounds.minY - point.y
          : point.y > bounds.maxY + EPS
            ? point.y - bounds.maxY
            : 0

      if (dx === 0 && dy === 0) continue

      const distanceSq = dx ** 2 + dy ** 2
      if (distanceSq >= nearestDistanceSq) continue

      nearestDistanceSq = distanceSq
      if (dx > 0) {
        nearestSide = point.x < bounds.minX ? "left" : "right"
      } else {
        nearestSide = point.y < bounds.minY ? "bottom" : "top"
      }
    }

    return nearestSide
  }

  private getNearestChipSide(point: Point) {
    let nearestSide: ChipSide | null = null
    let nearestDistance = Number.POSITIVE_INFINITY

    for (const chip of this.chipObstacleSpatialIndex.chips) {
      for (const [side, distance] of getSideDistances(point, chip.bounds)) {
        if (distance < nearestDistance) {
          nearestSide = side
          nearestDistance = distance
        }
      }
    }

    return nearestSide
  }

  override visualize(): GraphicsObject {
    return visualizeAvailableNetOrientationSolver({
      inputProblem: this.inputProblem,
      traces: this.traces,
      outputNetLabelPlacements: this.outputNetLabelPlacements,
      currentLabel: this.currentLabel,
      currentCandidateResults: this.currentCandidateResults,
      solved: this.solved,
    })
  }
}
