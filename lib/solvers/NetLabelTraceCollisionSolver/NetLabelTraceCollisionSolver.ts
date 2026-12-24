import type { Point } from "@tscircuit/math-utils"
import type { GraphicsObject } from "graphics-debug"
import { BaseSolver } from "lib/solvers/BaseSolver/BaseSolver"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import { visualizeInputProblem } from "lib/solvers/SchematicTracePipelineSolver/visualizeInputProblem"
import { SingleOverlapSolver } from "lib/solvers/TraceLabelOverlapAvoidanceSolver/sub-solvers/SingleOverlapSolver/SingleOverlapSolver"
import {
  getCenterFromAnchor,
  getRectBounds,
} from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/geometry"
import { segmentIntersectsRect } from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/collisions"
import { getColorFromString } from "lib/utils/getColorFromString"
import type { InputProblem } from "lib/types/InputProblem"
import type { CompletedTraceReroute } from "lib/solvers/TraceElbowTransitionSimplificationSolver/types"

const ON_PATH_EPS = 1e-6

function getClosestPointOnSegment(params: {
  point: Point
  segmentStart: Point
  segmentEnd: Point
}): Point {
  const { point, segmentStart, segmentEnd } = params
  const dx = segmentEnd.x - segmentStart.x
  const dy = segmentEnd.y - segmentStart.y
  const segmentLengthSq = dx * dx + dy * dy
  if (segmentLengthSq === 0) return { x: segmentStart.x, y: segmentStart.y }
  const projection =
    ((point.x - segmentStart.x) * dx + (point.y - segmentStart.y) * dy) /
    segmentLengthSq
  const clampedProjection = Math.max(0, Math.min(1, projection))
  return {
    x: segmentStart.x + clampedProjection * dx,
    y: segmentStart.y + clampedProjection * dy,
  }
}

function getClosestPointOnPath(point: Point, path: Point[]): Point {
  let closestPoint: Point = path[0]!
  let closestDistSq = Infinity
  for (let i = 0; i < path.length - 1; i++) {
    const candidatePoint = getClosestPointOnSegment({
      point,
      segmentStart: path[i]!,
      segmentEnd: path[i + 1]!,
    })
    const dx = candidatePoint.x - point.x
    const dy = candidatePoint.y - point.y
    const candidateDistSq = dx * dx + dy * dy
    if (candidateDistSq < closestDistSq) {
      closestDistSq = candidateDistSq
      closestPoint = candidatePoint
    }
  }
  return closestPoint
}

function isPointOnPath(point: Point, path: Point[]): boolean {
  const closestPoint = getClosestPointOnPath(point, path)
  return (
    Math.hypot(closestPoint.x - point.x, closestPoint.y - point.y) < ON_PATH_EPS
  )
}

/**
 * Merges all labels that touch/overlap with each other (transitively) around
 * a seed label into a single bounding-box label. This prevents the situation
 * where fixing one label collision re-routes the trace into an adjacent label.
 */
function buildMergedObstacleLabel(
  seedLabel: NetLabelPlacement,
  allLabels: NetLabelPlacement[],
): NetLabelPlacement {
  const TOUCH_MARGIN = 0.01

  const getBounds = (l: NetLabelPlacement) =>
    getRectBounds(l.center, l.width, l.height)

  const touches = (a: NetLabelPlacement, b: NetLabelPlacement) => {
    const ba = getBounds(a)
    const bb = getBounds(b)
    return (
      ba.minX <= bb.maxX + TOUCH_MARGIN &&
      ba.maxX >= bb.minX - TOUCH_MARGIN &&
      ba.minY <= bb.maxY + TOUCH_MARGIN &&
      ba.maxY >= bb.minY - TOUCH_MARGIN
    )
  }

  const group = new Set<NetLabelPlacement>([seedLabel])
  let changed = true
  while (changed) {
    changed = false
    for (const l of allLabels) {
      if (group.has(l)) continue
      if ([...group].some((g) => touches(g, l))) {
        group.add(l)
        changed = true
      }
    }
  }

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity
  for (const l of group) {
    const b = getBounds(l)
    if (b.minX < minX) minX = b.minX
    if (b.minY < minY) minY = b.minY
    if (b.maxX > maxX) maxX = b.maxX
    if (b.maxY > maxY) maxY = b.maxY
  }

  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const w = maxX - minX
  const h = maxY - minY

  return {
    ...seedLabel,
    center: { x: cx, y: cy },
    width: w,
    height: h,
  }
}

/**
 * Expands a merged obstacle label box across any chips whose interior overlaps
 * the box. Touching only at an anchor boundary (e.g. the label's host chip) has
 * zero interior overlap and is excluded.
 */
function buildExpandedObstacleBoundsWithOverlappingChips(
  obstacleLabel: NetLabelPlacement,
  chips: InputProblem["chips"],
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const OVERLAP_EPS = 0.01
  const initialBounds = getRectBounds(
    obstacleLabel.center,
    obstacleLabel.width,
    obstacleLabel.height,
  )
  let { minX, minY, maxX, maxY } = initialBounds
  let expanded = false
  const included = new Set<string>()
  let changed = true

  while (changed) {
    changed = false
    for (const chip of chips) {
      if (included.has(chip.chipId)) continue
      const cMinX = chip.center.x - chip.width / 2
      const cMaxX = chip.center.x + chip.width / 2
      const cMinY = chip.center.y - chip.height / 2
      const cMaxY = chip.center.y + chip.height / 2
      const overlapX = Math.min(maxX, cMaxX) - Math.max(minX, cMinX)
      const overlapY = Math.min(maxY, cMaxY) - Math.max(minY, cMinY)
      if (overlapX > OVERLAP_EPS && overlapY > OVERLAP_EPS) {
        included.add(chip.chipId)
        minX = Math.min(minX, cMinX)
        minY = Math.min(minY, cMinY)
        maxX = Math.max(maxX, cMaxX)
        maxY = Math.max(maxY, cMaxY)
        expanded = true
        changed = true
      }
    }
  }

  if (!expanded) return null

  return { minX, minY, maxX, maxY }
}

interface TraceLabelOverlap {
  trace: SolvedTracePath
  label: NetLabelPlacement
}

/**
 * Detects overlaps where a trace segment intersects a label from another net.
 * Point-only contact is allowed by segmentIntersectsRect; positive overlap on
 * a label edge is still a visual collision and should be rerouted.
 */
function detectTraceLabelOverlaps(
  traces: SolvedTracePath[],
  labels: NetLabelPlacement[],
): TraceLabelOverlap[] {
  const overlaps: TraceLabelOverlap[] = []
  for (const trace of traces) {
    for (const label of labels) {
      if (trace.globalConnNetId === label.globalConnNetId) continue
      const bounds = getRectBounds(label.center, label.width, label.height)
      const path = trace.tracePath
      for (let i = 0; i < path.length - 1; i++) {
        if (segmentIntersectsRect(path[i]!, path[i + 1]!, bounds)) {
          overlaps.push({ trace, label })
          break
        }
      }
    }
  }
  return overlaps
}

export interface NetLabelTraceCollisionSolverParams {
  inputProblem: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
}

const PADDING_BUFFER = 0.1
const MAX_DETOUR_ATTEMPTS = 3
const EXPANDED_PADDING_STEPS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5]

export class NetLabelTraceCollisionSolver extends BaseSolver {
  inputProblem: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]

  outputTraces: SolvedTracePath[]
  outputNetLabelPlacements: NetLabelPlacement[]
  completedReroutes: CompletedTraceReroute[] = []

  override activeSubSolver: SingleOverlapSolver | null = null
  private recentlyFailed = new Set<string>()
  private detourCounts = new Map<string, number>()
  private fallbackPaddingAttempt = new Map<string, number>()
  private expandedDetourCounts = new Map<string, number>()
  private expandedReroutedTraces = new Set<string>()
  private activeSubSolverUsedChipExpansion = false

  private currentOverlap: {
    trace: SolvedTracePath
    label: NetLabelPlacement
  } | null = null

  constructor(params: NetLabelTraceCollisionSolverParams) {
    super()
    this.inputProblem = params.inputProblem
    this.traces = params.traces
    this.netLabelPlacements = params.netLabelPlacements
    this.outputTraces = [...params.traces]
    this.outputNetLabelPlacements = [...params.netLabelPlacements]
  }

  override getConstructorParams(): ConstructorParameters<
    typeof NetLabelTraceCollisionSolver
  >[0] {
    return {
      inputProblem: this.inputProblem,
      traces: this.traces,
      netLabelPlacements: this.netLabelPlacements,
    }
  }

  override _step() {
    if (this.activeSubSolver) {
      this.activeSubSolver.step()

      if (this.activeSubSolver.solved) {
        const solvedPath = this.activeSubSolver.solvedTracePath
        if (solvedPath) {
          this.completedReroutes.push({
            initialTrace: {
              ...this.activeSubSolver.initialTrace,
              tracePath: this.activeSubSolver.initialTrace.tracePath.map(
                (point) => ({ ...point }),
              ),
            },
            reroutedTracePath: solvedPath.map((point) => ({ ...point })),
            label: this.activeSubSolver.label,
            detourCount: this.activeSubSolver.detourCount,
          })
          const idx = this.outputTraces.findIndex(
            (t) => t.mspPairId === this.activeSubSolver!.initialTrace.mspPairId,
          )
          if (idx !== -1) {
            const oldPath = this.outputTraces[idx]!.tracePath
            this.outputTraces[idx] = {
              ...this.outputTraces[idx],
              tracePath: solvedPath,
            }
            if (this.activeSubSolverUsedChipExpansion) {
              this.expandedReroutedTraces.add(this.outputTraces[idx]!.mspPairId)
            }
            this.reanchorLabelsOnMovedTrace(this.outputTraces[idx]!, oldPath)
          }
        }
        this.activeSubSolver = null
        this.activeSubSolverUsedChipExpansion = false
        this.currentOverlap = null
      } else if (this.activeSubSolver.failed) {
        const key = this.getOverlapKey(
          this.activeSubSolver.initialTrace,
          this.activeSubSolver.label,
        )
        const expandedBounds = buildExpandedObstacleBoundsWithOverlappingChips(
          this.activeSubSolver.label,
          this.inputProblem.chips,
        )
        if (this.currentOverlap && expandedBounds) {
          const expandedAttempt = this.expandedDetourCounts.get(key) ?? 0
          if (expandedAttempt < EXPANDED_PADDING_STEPS.length) {
            this.expandedDetourCounts.set(key, expandedAttempt + 1)
            this.activeSubSolverUsedChipExpansion = true
            this.activeSubSolver = new SingleOverlapSolver({
              trace: this.activeSubSolver.initialTrace,
              label: this.activeSubSolver.label,
              detourObstacleBounds: expandedBounds,
              problem: this.inputProblem,
              paddingBuffer: EXPANDED_PADDING_STEPS[expandedAttempt]!,
              detourCount: 0,
              tracesToAvoidOverlapping: this.outputTraces,
              netLabelPlacements: this.outputNetLabelPlacements,
            })
            return
          }
        } else if (
          this.currentOverlap &&
          this.expandedReroutedTraces.has(
            this.activeSubSolver.initialTrace.mspPairId,
          )
        ) {
          // A trace displaced by chip-expanded avoidance may cross a secondary
          // label whose default padding coincides with an existing grid trace;
          // retry wider linear paddings before giving up on that secondary hit.
          const padAttempt = this.fallbackPaddingAttempt.get(key) ?? 0
          if (padAttempt + 1 < MAX_DETOUR_ATTEMPTS) {
            this.fallbackPaddingAttempt.set(key, padAttempt + 1)
            this.activeSubSolverUsedChipExpansion = false
            this.activeSubSolver = new SingleOverlapSolver({
              trace: this.activeSubSolver.initialTrace,
              label: this.activeSubSolver.label,
              problem: this.inputProblem,
              paddingBuffer: PADDING_BUFFER * (padAttempt + 2),
              detourCount: 0,
              tracesToAvoidOverlapping: this.outputTraces,
              netLabelPlacements: this.outputNetLabelPlacements,
            })
            return
          }
        }
        this.recentlyFailed.add(key)
        this.activeSubSolver = null
        this.activeSubSolverUsedChipExpansion = false
        this.currentOverlap = null
      }
      return
    }

    const overlaps = detectTraceLabelOverlaps(
      this.outputTraces,
      this.outputNetLabelPlacements,
    )

    const actionable = overlaps.filter((o) => {
      const key = this.getOverlapKey(o.trace, o.label)
      return !this.recentlyFailed.has(key)
    })

    if (actionable.length === 0) {
      this.solved = true
      return
    }

    const next = actionable[0]

    const traceToFix = this.outputTraces.find(
      (t) => t.mspPairId === next.trace.mspPairId,
    )!

    this.currentOverlap = next

    // Merge all touching/overlapping labels into one obstacle so that fixing
    // one collision doesn't immediately create another with an adjacent label.
    const mergedLabel = buildMergedObstacleLabel(
      next.label,
      this.outputNetLabelPlacements.filter(
        (l) => l.globalConnNetId !== traceToFix.globalConnNetId,
      ),
    )

    const mergeKey = `${next.trace.mspPairId}::merged::${mergedLabel.center.x},${mergedLabel.center.y},${mergedLabel.width},${mergedLabel.height}`
    const detourCount = this.detourCounts.get(mergeKey) ?? 0
    if (detourCount >= MAX_DETOUR_ATTEMPTS) {
      this.recentlyFailed.add(this.getOverlapKey(next.trace, next.label))
      this.currentOverlap = null
      return
    }
    this.detourCounts.set(mergeKey, detourCount + 1)

    this.activeSubSolver = new SingleOverlapSolver({
      trace: traceToFix,
      label: mergedLabel,
      problem: this.inputProblem,
      paddingBuffer: PADDING_BUFFER,
      detourCount,
      tracesToAvoidOverlapping: this.outputTraces,
      netLabelPlacements: this.outputNetLabelPlacements,
    })
  }

  /**
   * When a trace is rerouted, net labels that were anchored on the old path
   * can be left floating in space. Snap their anchor back onto the new path.
   */
  private reanchorLabelsOnMovedTrace(
    movedTrace: SolvedTracePath,
    oldPath: Point[],
  ) {
    for (let i = 0; i < this.outputNetLabelPlacements.length; i++) {
      const label = this.outputNetLabelPlacements[i]!
      if (label.globalConnNetId !== movedTrace.globalConnNetId) continue
      if (isPointOnPath(label.anchorPoint, movedTrace.tracePath)) continue
      if (!isPointOnPath(label.anchorPoint, oldPath)) continue

      const newAnchor = getClosestPointOnPath(
        label.anchorPoint,
        movedTrace.tracePath,
      )
      this.outputNetLabelPlacements[i] = {
        ...label,
        anchorPoint: newAnchor,
        center: getCenterFromAnchor(
          newAnchor,
          label.orientation,
          label.width,
          label.height,
        ),
      }
    }
  }

  getOutput() {
    return {
      traces: this.outputTraces,
      completedReroutes: this.completedReroutes,
      netLabelPlacements: this.outputNetLabelPlacements,
    }
  }

  private getOverlapKey(trace: SolvedTracePath, label: NetLabelPlacement) {
    return `${trace.mspPairId}::${label.globalConnNetId}`
  }

  override visualize(): GraphicsObject {
    if (this.activeSubSolver) return this.activeSubSolver.visualize()

    const graphics = visualizeInputProblem(this.inputProblem)
    if (!graphics.lines) graphics.lines = []
    if (!graphics.rects) graphics.rects = []
    if (!graphics.points) graphics.points = []

    for (const trace of this.outputTraces) {
      graphics.lines.push({
        points: trace.tracePath,
        strokeColor: "purple",
      } as any)
    }

    for (const label of this.outputNetLabelPlacements) {
      graphics.rects.push({
        center: label.center,
        width: label.width,
        height: label.height,
        fill: getColorFromString(label.globalConnNetId, 0.35),
        strokeColor: getColorFromString(label.globalConnNetId, 0.9),
        label: `netId: ${label.netId}\nglobalConnNetId: ${label.globalConnNetId}`,
      } as any)
      graphics.points.push({
        x: label.anchorPoint.x,
        y: label.anchorPoint.y,
        color: getColorFromString(label.globalConnNetId, 0.9),
      } as any)
    }

    if (this.currentOverlap) {
      graphics.lines.push({
        points: this.currentOverlap.trace.tracePath,
        strokeColor: "red",
      } as any)
      graphics.rects.push({
        center: this.currentOverlap.label.center,
        width: this.currentOverlap.label.width,
        height: this.currentOverlap.label.height,
        fill: "rgba(255,0,0,0.3)",
        strokeColor: "red",
      } as any)
    }

    return graphics
  }
}
