import { DEV_SERVER_STARTABLE_WITH } from '../constants'

/**
 * Names the declaration that starts a Vite or react-scripts app whose only gap is its own `dev` or `start` script.
 *
 * Why it exists: the readiness is read without a run's declaration, so an app whose script only wraps its server reads not ready although `devServer.command` starts it. The word stands beside `ready: false` in the whole status and, being short, in the answer of `codebook_status` too ({@link leanStatusOf}). Called for the root app and for each app below it by the readers of both adapters' readiness.
 * @param gaps - The app's gaps, each marked when the declared command stands in for the script it is about; a `package.json` that cannot be read is no such gap.
 * @returns `startableWith` for an app with that one gap, and nothing for every other.
 * @example startableWithOf([{ liftedByCommand: true }]) // => { startableWith: 'devServer.command' }
 * @example startableWithOf([{}, { liftedByCommand: true }]) // => {}
 */
export function startableWithOf(gaps: readonly { liftedByCommand?: true }[]): {
  startableWith?: typeof DEV_SERVER_STARTABLE_WITH
} {
  return gaps.length === 1 && gaps[0]?.liftedByCommand
    ? { startableWith: DEV_SERVER_STARTABLE_WITH }
    : {}
}
