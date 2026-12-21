import { expect, test } from "bun:test"
import { getAnchoredNetLabelRenderedBounds } from "lib/solvers/InlineNetLabelSolver/getAnchoredNetLabelRenderedBounds"
import { getOutputLabelCollisions } from "lib/solvers/InlineNetLabelSolver/getOutputLabelCollisions"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"
import inputProblem from "./assets/rail-symbol-blocks-adjacent-inline-label.input.json"
import "tests/fixtures/matcher"

const SIGNAL_PIN_ID = "schematic_port_5"
const GROUND_PIN_ID = "schematic_port_3"

test("rail symbol next to an inline-eligible label on the same chip side", async () => {
  const solver = new SchematicTracePipelineSolver(inputProblem as InputProblem)
  solver.solve()

  expect(solver.solved).toBe(true)
  const output = solver.netLabelToTraceSolver!.getOutput()

  // The signal pin keeps the inline label it is eligible for.
  const inlineLabel = output.inlineNetLabelPlacements!.find((label) =>
    label.pinIds.includes(SIGNAL_PIN_ID),
  )!
  expect(inlineLabel).toBeDefined()
  expect(inlineLabel.netId).toBe("KILL_N")
  expect(
    output.netLabelPlacements.some((label) =>
      label.pinIds.includes(SIGNAL_PIN_ID),
    ),
  ).toBe(false)

  // The ground symbol of the next pin starts beyond the end of that stub and
  // is still wired to its own pin.
  const stubEnd = inlineLabel.stubTracePath!.at(-1)!
  const groundLabel = output.netLabelPlacements.find((label) =>
    label.pinIds.includes(GROUND_PIN_ID),
  )!
  const groundBounds = getAnchoredNetLabelRenderedBounds(groundLabel)
  expect(groundBounds.maxY).toBeLessThan(stubEnd.y)
  const groundPin = inputProblem.chips[0]!.pins.find(
    (pin) => pin.pinId === GROUND_PIN_ID,
  )!
  expect(groundLabel.anchorPoint.x).toBeCloseTo(groundPin.x)
  expect(
    output.traces.some(
      (trace) =>
        trace.globalConnNetId === groundLabel.globalConnNetId &&
        trace.tracePath.some(
          (point) =>
            Math.abs(point.x - groundPin.x) < 1e-6 &&
            Math.abs(point.y - groundPin.y) < 1e-6,
        ) &&
        trace.tracePath.some(
          (point) =>
            Math.abs(point.x - groundLabel.anchorPoint.x) < 1e-6 &&
            Math.abs(point.y - groundLabel.anchorPoint.y) < 1e-6,
        ),
    ),
  ).toBe(true)

  expect(getOutputLabelCollisions(output)).toEqual([])
  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
