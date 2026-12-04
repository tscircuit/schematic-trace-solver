import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"
import inputProblem from "./assets/rail-symbol-blocks-adjacent-inline-label.input.json"
import "tests/fixtures/matcher"

test("rail symbol next to an inline-eligible label on the same chip side", async () => {
  const solver = new SchematicTracePipelineSolver(inputProblem as InputProblem)
  solver.solve()

  expect(solver.solved).toBe(true)
  await expect(solver).toMatchSolverSnapshot(import.meta.path)
})
