import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"
import "tests/fixtures/matcher"
import inputProblem from "./assets/repro-usb-pd-motherboard-power-input-sheet.input.json"

// Complete "power_input" sheet (2 · USB-PD sink, input eFuse, 5 V, 3.3 V AON) from
// MustafaMulla29/usb-pd-motherboard 1.0.25.
// Input is the group-trace-render-input-problem debug output of
// @tscircuit/core 0.0.2502 for that sheet, captured before solver normalization.
// JPD (USB-C), UPDIN (CH224Q PD sink), UIN (TPS16630 eFuse), the 5 V buck and
// the 3.3 V always-on regulator with their passives: 48 chips, 28 nets.
test("usb pd motherboard power input sheet", async () => {
  const solver = new SchematicTracePipelineSolver(
    inputProblem as InputProblem,
    { hideRatsNet: true },
  )
  solver.solve()
  expect(solver.solved).toBe(true)

  // Core uses source net names as netId. Supply display text only after routing
  // so snapshot labels are readable without affecting any solver decisions.
  for (const connection of solver.inputProblem.netConnections) {
    connection.netLabelText = connection.netId
  }

  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
