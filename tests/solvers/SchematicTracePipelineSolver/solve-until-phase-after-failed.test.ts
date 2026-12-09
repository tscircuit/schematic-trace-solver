import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"
import inputProblem from "../../assets/example01.json"

test("solveUntilPhase returns when the pipeline fails before the phase", () => {
  const solver = new SchematicTracePipelineSolver(
    structuredClone(inputProblem) as unknown as InputProblem,
  )
  // Run out of iterations long before the last phase is reached.
  solver.MAX_ITERATIONS = 5

  // Guard step() so a regression fails this test instead of hanging the
  // test runner.
  const step = solver.step.bind(solver)
  let stepsAfterFailed = 0
  solver.step = () => {
    if (solver.failed && ++stepsAfterFailed > 100) {
      throw new Error("solveUntilPhase kept stepping a failed pipeline")
    }
    step()
  }

  expect(() => solver.solveUntilPhase("netLabelToTraceSolver")).not.toThrow()
  expect(solver.failed).toBe(true)
  expect(solver.getCurrentPhase()).not.toBe("netLabelToTraceSolver")
})
