import { expect, test } from "bun:test"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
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

  // P1_10 carries displayVcom on a stub that leaves the pin straight out. The
  // VCC rail joining VDD1 and VDD2 makes room for it, so nothing is routed up
  // U1's pin row through the unconnected DEC2 and P1_13 pins above P1_10.
  const output = solver.netLabelToTraceSolver!.getOutput()
  const u1Pins = solver.inputProblem.chips.find((chip) =>
    chip.pins.some((pin) => pin.pinId === "schematic_port_131"),
  )!.pins
  const getU1Pin = (pinId: string) => u1Pins.find((pin) => pin.pinId === pinId)!
  const displayVcomPin = getU1Pin("schematic_port_131")
  const displayVcomStub = output.inlineNetLabelPlacements.find((label) =>
    label.pinIds.includes(displayVcomPin.pinId),
  )!.stubTracePath!
  expect(displayVcomStub[0]).toEqual({
    x: displayVcomPin.x,
    y: displayVcomPin.y,
  })
  expect(displayVcomStub[1].x).toBeLessThan(displayVcomPin.x)
  expect(displayVcomStub[1].y).toBeCloseTo(displayVcomPin.y)
  for (const unconnectedPinId of ["schematic_port_129", "schematic_port_130"]) {
    const unconnectedPin = getU1Pin(unconnectedPinId)
    expect(
      output.traces.some((trace) =>
        tracePathContainsPoint(trace.tracePath, unconnectedPin),
      ),
    ).toBe(false)
  }

  // Core uses source net names as netId. Supply display text only after routing
  // so snapshot labels are readable without affecting any solver decisions.
  for (const connection of solver.inputProblem.netConnections) {
    connection.netLabelText = connection.netId
  }

  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
