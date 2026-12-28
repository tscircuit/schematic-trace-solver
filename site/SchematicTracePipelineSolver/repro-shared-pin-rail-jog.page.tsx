import type { InputProblem } from "lib/types/InputProblem"
import { PipelineDebugger } from "site/components/PipelineDebugger"
import input from "../../tests/repros/assets/repro-shared-pin-rail-jog.input.json"

export default () => (
  <PipelineDebugger
    inputProblem={structuredClone(input) as unknown as InputProblem}
  />
)
