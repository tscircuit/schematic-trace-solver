import { expect, test } from "bun:test"
import { countPathIntersections } from "lib/solvers/Example28Solver/geometry"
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

  // L5V's BUCK5_SW pin is on the bottom of the inductor, and the net's label
  // may only face up. The label turns around just below the pin instead of
  // moving past R5VFB1 and R5VFB2, so its connector crosses no other net.
  const { traces } = solver.netLabelToTraceSolver!.getOutput()
  const inductorLabelConnector = traces.find(
    (trace) =>
      trace.pinIds.length === 1 && trace.pinIds[0] === "schematic_port_128",
  )!
  expect(inductorLabelConnector).toBeDefined()
  for (const trace of traces) {
    if (trace.globalConnNetId === inductorLabelConnector.globalConnNetId) {
      continue
    }
    expect(
      countPathIntersections(inductorLabelConnector.tracePath, trace.tracePath),
    ).toBe(0)
  }

  // Core uses source net names as netId. Supply display text only after routing
  // so snapshot labels are readable without affecting any solver decisions.
  for (const connection of solver.inputProblem.netConnections) {
    connection.netLabelText = connection.netId
  }

  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
