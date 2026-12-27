import { maskRunSecrets } from './maskRunSecrets'

/** One channel's masker of the values a launch handed its process: feed text to `write`, call `end` once at the channel's end. */
type FixedValueMaskStage = {
  /** Returns the text, each value masked, that is settled now; an ending that may still begin a value waits for the next text. */
  write(text: string): string
  /** The ending that waits, as written. */
  waiting(): string
  /** Ends the channel: the ending still held goes on as written, since no more text can complete a value with it. */
  end(): string
}

/**
 * Measures the longest ending of a text that begins one of the values without being all of it: what must wait for the next text before a value it may begin can be masked whole.
 * Called by {@link createFixedValueMaskStage} for each write's masked text.
 * @param text - The masked text about to be released.
 * @param values - The values the stage masks.
 * @returns
 * - the ending's length, at most the longest value's length less one
 * - `0` when the text ends in no value's start
 * @example
 * valueStartLength('hold 0f3c', new Set(['0f3c9a1e'])) // => 4
 * valueStartLength('hold 0f3c\n', new Set(['0f3c9a1e'])) // => 0
 */
function valueStartLength(text: string, values: ReadonlySet<string>): number {
  let longest = 0
  for (const value of values)
    // From the longest candidate down, so the first ending found is this value's longest start.
    for (
      let length = Math.min(value.length - 1, text.length);
      length > longest;
      length--
    )
      if (text.endsWith(value.slice(0, length))) {
        longest = length
        break
      }
  return longest
}

/**
 * Makes the stateful masker of one output channel for the values a launch handed its process, so each reads [masked] also where a write boundary splits it.
 * Why it exists: a Bun launch's hold token leaves the test's `process.env`, but a `Bun.spawn` or `Bun.spawnSync` child started without `env`, and a `Worker`, still get it from the environment Bun started with (Bun 1.4.5), and either may print it to the test's output. Likewise the baseline switch of a node or tsx launch erases its path from `process.execArgv`, but the process's command line keeps it, and `process.report.getReport()` prints it.
 * Only an ending that begins a value without being all of it waits, for the channel's next text or its end, and nothing is released on a timer: any other text is released at once, so output keeps its order and time around a debugger stop. Released text never ends in a value's start, so no later text can complete a value with it.
 * Called by {@link createStreamedOutput} and {@link ArrivalOrderedOutput} for each channel when their caller names such values ({@link OutputMasks.fixedValues}): the owned Bun test launch ({@link launchNodeTest}) and every node or tsx launch of {@link launchNodeServer}.
 * @param values - The values, each masked exactly.
 * @returns A fresh {@link FixedValueMaskStage}; one per channel, never shared.
 * @example
 * const stage = createFixedValueMaskStage(new Set(['0f3c9a1e']))
 * stage.write('hold 0f3c') + stage.write('9a1e seen\n') + stage.end() // => 'hold [masked] seen\n'
 */
export function createFixedValueMaskStage(
  values: ReadonlySet<string>,
): FixedValueMaskStage {
  // The start of a value that the next text may complete; never a whole value.
  let held = ''
  return {
    write: (text) => {
      const masked = maskRunSecrets(held + text, values)
      const heldLength = valueStartLength(masked, values)
      held = masked.slice(masked.length - heldLength)
      return masked.slice(0, masked.length - heldLength)
    },
    waiting: () => held,
    end: () => {
      const rest = held
      held = ''
      return rest
    },
  }
}
