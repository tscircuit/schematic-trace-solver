import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import { simplifyPath } from "lib/solvers/TraceCleanupSolver/simplifyPath"
import type { InputProblem } from "lib/types/InputProblem"
import "tests/fixtures/matcher"
import inputProblem from "./assets/repro-wireless-split-keyboard-debug-sheet.input.json"

// Complete "debug" sheet (06 · SWD, reset and battery measurement) from the left half of
// rushabhcodes/wireless-split-keyboard 0.4.4.
// Release e5afbf6a-903e-4b4f-9fe5-8eca7d5f1797, captured before solver
// normalization with core 0.0.2494 at cf1f48f.
// J_SWD, the reset switch, the battery-sense divider and FETs, and test points.
test("wireless split keyboard debug sheet", async () => {
  const solver = new SchematicTracePipelineSolver(inputProblem as InputProblem)
  solver.solve()
  expect(solver.solved).toBe(true)

  // R_BAT_EN's ground drops straight to the rail it shares with Q_BAT_N. The
  // anchored batterySenseEnable label it first routed around is drawn inline
  // beside Q_BAT_N's gate, clear of that path.
  const groundTrace = solver
    .netLabelToTraceSolver!.getOutput()
    .traces.find(
      (trace) =>
        trace.pinIds.includes("schematic_port_382") &&
        trace.pinIds.includes("schematic_port_387"),
    )!
  const groundPath = simplifyPath(groundTrace.tracePath)
  expect(groundPath).toHaveLength(4)
  expect(groundPath[1]!.x).toBeCloseTo(groundPath[0]!.x)
  expect(solver.inlineNetLabelSolver!.stats).toMatchObject({
    restoredSupersededLabelRerouteCount: 1,
  })

  // Core uses source net names as netId. Supply display text only after routing
  // so snapshot labels are readable without affecting any solver decisions.
  for (const connection of solver.inputProblem.netConnections) {
    connection.netLabelText = connection.netId
  }

  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
