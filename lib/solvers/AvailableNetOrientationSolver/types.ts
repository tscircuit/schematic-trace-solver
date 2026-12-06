import type { Point } from "@tscircuit/math-utils"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import type { InputProblem } from "lib/types/InputProblem"
import type { FacingDirection } from "lib/utils/dir"

export interface AvailableNetOrientationSolverParams {
  inputProblem: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
}

export type Bounds = {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export type ChipSide = "left" | "right" | "top" | "bottom"

export type CandidateLabel = {
  orientation: FacingDirection
  anchorPoint: Point
  connectorSource?: Point
  connectorTracePath?: Point[]
  center: Point
  width: number
  height: number
}

export type CandidateStatus =
  | "valid"
  | "chip-collision"
  | "pin-collision"
  | "text-collision"
  | "trace-collision"
  | "trace-clearance-violation"
  | "netlabel-collision"

export type CandidatePhase =
  | "rotate"
  | "trace-anchor"
  | "connected-rail-shift"
  | "downward-ground-rail-extension"
  | "outward-trace-anchor"
  | "shift"
  | "lateral-shift"
  | "outward-u-turn"

export type EvaluatedCandidate = CandidateLabel & {
  status: CandidateStatus
  selected: boolean
  phase: CandidatePhase
  distance?: number
  outwardDistance?: number
}
