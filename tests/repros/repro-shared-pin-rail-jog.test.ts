import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import {
  getVisibleTraceLength,
  getVisibleTraceSegmentCount,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import type { InputProblem } from "lib/types/InputProblem"
import input from "./assets/repro-shared-pin-rail-jog.input.json"

for (const direction of [1, -1]) {
  test(`keeps the supply and both loads on a straight shared rail (mirror ${direction})`, () => {
    const problem = structuredClone(input) as unknown as InputProblem
    if (direction < 0) {
      for (const chip of problem.chips) {
        chip.center.x *= -1
        for (const pin of chip.pins) {
          pin.x *= -1
          if (pin._facingDirection === "x-") pin._facingDirection = "x+"
        }
      }
    }
    const solver = new SchematicTracePipelineSolver(problem, {
      hideRatsNet: true,
    })
    solver.solve()
    expect(solver.solved).toBe(true)
    // The return from C used to pull the middle of the rail from x=0.6
    // to x=0.8 between the tap and B, introducing two unnecessary turns.
    for (const output of [
      solver.inlineNetLabelSolver!.getOutput(),
      solver.netLabelToTraceSolver!.getOutput(),
    ]) {
      const traces = output.traces
      expect(getVisibleTraceSegmentCount(traces)).toBe(6)
      expect(getVisibleTraceLength(traces)).toBeCloseTo(6.2, 6)
      const tap = { x: 0.6 * direction, y: 1.6 }
      expect(
        traces.filter((t) => tracePathContainsPoint(t.tracePath, tap)),
      ).toHaveLength(2)
      for (const pin of problem.chips.flatMap((chip) => chip.pins)) {
        expect(
          traces.some((t) => tracePathContainsPoint(t.tracePath, pin)),
        ).toBe(true)
      }
    }
  })
}
