/**
 * Says what the gate ran on, as the summary's `Checkout:` line.
 *
 * Why: a run with `--allow-dirty` writes `GATE: pass` into the same `artifacts/gate/<short HEAD>/summary.txt` as the real gate, but asks for neither a clean checkout nor the newest `main`; `merge-pr.mjs` takes `Checkout: clean` alone (Cycle 0068, D13).
 * Called by `runGate` in `gate.mjs`; the line is the first line it prints (the summary's `HEAD` and `Logs in` lines come before it).
 *
 * @param {boolean} isTrial - Whether the run has `--allow-dirty`.
 * @param {string[]} changes - What {@link listCheckoutChanges} reported when the gate started.
 * @returns {string} `Checkout: Trial (--allow-dirty)` for every trial, also on a clean checkout; else `Checkout: clean`, or `Checkout: changed` when a change came after the gate had refused none.
 * @example
 * describeGateCheckout(false, []) // => 'Checkout: clean'
 * describeGateCheckout(true, []) // => 'Checkout: Trial (--allow-dirty)'
 */
export function describeGateCheckout(isTrial, changes) {
  if (isTrial) return 'Checkout: Trial (--allow-dirty)'
  return changes.length === 0 ? 'Checkout: clean' : 'Checkout: changed'
}
