import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import { countPathIntersections } from "lib/solvers/Example28Solver/geometry"
import { simplifyPath } from "lib/solvers/TraceCleanupSolver/simplifyPath"
import type { InputProblem } from "lib/types/InputProblem"
import { doesPathOverlapTraceStrokes } from "lib/utils/doesPathCoincideWithTraces"
import "tests/fixtures/matcher"
import inputProblem from "./assets/repro-wireless-split-keyboard-power-sheet.input.json"

// Complete "power" sheet (03 · Li-ion charging and 3V supply) from the left half of
// rushabhcodes/wireless-split-keyboard 0.4.4.
// Release e5afbf6a-903e-4b4f-9fe5-8eca7d5f1797, captured before solver
// normalization with core 0.0.2494 at cf1f48f.
// U_CHG (BQ25185) charger and U_REG (TPS63802) buck-boost with their passives.
test("wireless split keyboard power sheet", async () => {
  const solver = new SchematicTracePipelineSolver(inputProblem as InputProblem)
  solver.solve()
  expect(solver.solved).toBe(true)

  // U_REG's GND pin sits between L1 and L2, level with L_BUCK's SW_NODE2 pin.
  // Its ground connector runs straight out and turns down once, and the
  // SW_NODE2 trace from L2 crosses it instead of being drawn on top of it.
  const { traces } = solver.netLabelToTraceSolver!.getOutput()
  const groundConnector = traces.find(
    (trace) =>
      trace.pinIds.length === 1 && trace.pinIds[0] === "schematic_port_289",
  )!
  const swNode2Trace = traces.find(
    (trace) =>
      trace.pinIds.includes("schematic_port_288") &&
      trace.pinIds.includes("schematic_port_299"),
  )!
  expect(simplifyPath(groundConnector.tracePath)).toHaveLength(3)
  expect(
    doesPathOverlapTraceStrokes(swNode2Trace.tracePath, [groundConnector]),
  ).toBe(false)
  expect(
    countPathIntersections(swNode2Trace.tracePath, groundConnector.tracePath),
  ).toBe(1)

  // Core uses source net names as netId. Supply display text only after routing
  // so snapshot labels are readable without affecting any solver decisions.
  for (const connection of solver.inputProblem.netConnections) {
    connection.netLabelText = connection.netId
  }

  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
