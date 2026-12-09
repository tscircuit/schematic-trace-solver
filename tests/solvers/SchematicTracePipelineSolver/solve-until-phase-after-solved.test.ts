import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"
import inputProblem from "../../assets/example01.json"

test("solveUntilPhase returns once the pipeline is solved", () => {
  const solver = new SchematicTracePipelineSolver(
    structuredClone(inputProblem) as unknown as InputProblem,
  )
  solver.solve()
  expect(solver.solved).toBe(true)

  // A solved pipeline never reaches an earlier phase again. Guard step() so a
  // regression fails this test instead of hanging the test runner.
  const step = solver.step.bind(solver)
  let stepsAfterSolved = 0
  solver.step = () => {
    if (solver.solved && ++stepsAfterSolved > 100) {
      throw new Error("solveUntilPhase kept stepping a solved pipeline")
    }
    step()
  }

  expect(() => solver.solveUntilPhase("traceOverlapShiftSolver")).not.toThrow()
  expect(solver.solved).toBe(true)
})
