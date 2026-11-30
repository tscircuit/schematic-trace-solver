import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"
import "tests/fixtures/matcher"
import inputProblem from "./assets/repro-wireless-split-keyboard-processor-sheet.input.json"

// Complete "processor" sheet (02 · nRF52840 and clocks) from the left half of
// rushabhcodes/wireless-split-keyboard 0.4.4.
// Release e5afbf6a-903e-4b4f-9fe5-8eca7d5f1797, captured before solver
// normalization with core 0.0.2494 at cf1f48f.
// U1 (nRF52840) with its decoupling bank, DC/DC inductors and both crystals.
test("wireless split keyboard processor sheet", async () => {
  const solver = new SchematicTracePipelineSolver(inputProblem as InputProblem)
  solver.solve()
  expect(solver.solved).toBe(true)

  // Core uses source net names as netId. Supply display text only after routing
  // so snapshot labels are readable without affecting any solver decisions.
  for (const connection of solver.inputProblem.netConnections) {
    connection.netLabelText = connection.netId
  }

  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
