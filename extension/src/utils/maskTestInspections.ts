import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import type { inspectNodeTestVariables } from './inspectNodeTestVariables'
import { maskInspections } from './maskInspections'
import { maskedStateOf } from './maskSavedDebugSnapshot'

/** What a stop of a test inspected: each fact with the debugger's variable it came from, at the same place of the other list. */
type InspectedTestStop = Pick<
  Awaited<ReturnType<typeof inspectNodeTestVariables>>,
  'facts' | 'variables'
>

/**
 * Masks what a stop of a test inspected by the debugger state saved with it, in the facts and in the variables beside them.
 *
 * Why it exists: a test's capture hands on both lists, and the chat can read the variables at the stop's snapshot address; one that kept its value would show what the fact beside it hides. A variable of a type inspection holds the value as well.
 * Called by {@link OwnedNodeTestRun} once the stop's debugger state is read.
 * @param inspected - What {@link inspectNodeTestVariables} read.
 * @param debuggerSnapshot - The debugger state of the same stop.
 * @returns Both lists, masked by {@link maskInspections}.
 * @example maskTestInspections({ facts, variables }, snapshot).variables[0]?.value // => '[masked]'
 */
export function maskTestInspections(
  { facts, variables }: InspectedTestStop,
  debuggerSnapshot: ReplayDebugSnapshot,
): InspectedTestStop {
  const state = maskedStateOf(debuggerSnapshot)
  const values = maskInspections(
    variables.map(({ value }, index) => ({
      path: facts[index]?.path ?? '',
      mode: 'value' as const,
      display: value,
    })),
    state,
  )
  return {
    facts: maskInspections(facts, state),
    variables: variables.map((variable, index) => ({
      ...variable,
      value: values[index]?.display ?? variable.value,
    })),
  }
}
