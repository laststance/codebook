import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

/**
 * Tells whether a recorded stop is one of a PHP program. A run of PHP is the only one that stops in a `.php` file, so the paused frame tells the language of the whole stack.
 * Called by {@link ReplayDebugAdapter} for the call stack and by {@link maskSavedDebugSnapshot} for the variables, whose rules for JavaScript do not fit PHP.
 * @param snapshot - A recorded debugger state.
 * @returns `false` too for a stop whose executed source was not recorded.
 * @example isPhpStop({ ...snapshot, frames: [{ ...frame, source: { ...source, name: 'src/Cart.php' } }] }) // => true
 */
export function isPhpStop({
  frames,
}: Pick<ReplayDebugSnapshot, 'frames'>): boolean {
  return frames[0]?.source?.name.endsWith('.php') ?? false
}
