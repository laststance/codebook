import {
  BASH_NOT_LISTED_NAME,
  STOP_REPLAY_VALUES_TOO_LONG,
  BASH_VALUE_NOT_SHOWN_START,
  PHP_COMPUTED_NOT_READ,
  PHP_HOOK_NOT_RUN,
  REPLAY_DEBUG_VALUE_NOT_SHOWN,
} from '../constants'

import { isLldbErrorValue } from './isLldbErrorValue'

/** The type of a JavaScript text, and what stands for one too long to scan, which the capture leaves out ({@link boundedClassNameOf}); a recorded text stands in quotes. */
const JAVASCRIPT_TEXT_TYPE = 'string'

/**
 * Says whether a recorded text is not the program's value but Codebook's or the debugger's word that the value was not recorded.
 *
 * Why it exists: a snapshot has one field for a value, so what stands for a missing one looks like a value to whoever reads it. Every language's program texts stand in quotes and none begins as these do.
 * Called by {@link recordedFactAt} and {@link namesHeldBy}, so that a figure shows such a value as a gap and no refusal offers it. A stand-in a new writer of a snapshot brings belongs here.
 * @param recorded - The recorded value; with its name and type for a variable.
 * @returns
 * - `true` for a value of Bash or PHP or a stop's values that were too long, a property of PHP that a hook or PHP itself computes, a Rust or Swift value that was too long or that LLDB could not read, a JavaScript text that was too long, and the row that stands for what is not listed of Bash or PHP
 * - `false` for a value, also for `[masked]` and for `[not set]`, which says what the shell held
 * @example isReplayValueStandIn({ value: '[not shown: 9,000 characters]' }) // => true
 * @example isReplayValueStandIn({ value: '"[not shown: 9,000 characters]"' }) // => false
 */
export function isReplayValueStandIn({
  name,
  value,
  type,
}: {
  name?: string
  value: string
  type?: string | undefined
}): boolean {
  return (
    value === STOP_REPLAY_VALUES_TOO_LONG ||
    value.startsWith(BASH_VALUE_NOT_SHOWN_START) ||
    value === PHP_HOOK_NOT_RUN ||
    value === PHP_COMPUTED_NOT_READ ||
    value === REPLAY_DEBUG_VALUE_NOT_SHOWN ||
    isLldbErrorValue(value) ||
    (value === JAVASCRIPT_TEXT_TYPE && type === JAVASCRIPT_TEXT_TYPE) ||
    // `text` is a type of Bash, whose variables have no space in their names; PHP has no such type.
    (name === BASH_NOT_LISTED_NAME && type === 'text')
  )
}
