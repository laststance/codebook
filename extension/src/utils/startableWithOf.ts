import { DEV_SERVER_STARTABLE_WITH } from '../constants'

/**
 * Names the declaration that starts a Vite or react-scripts app whose only gap is its own `dev` or `start` script.
 *
 * Why it exists: the readiness is read without a run's declaration, so an app whose script only wraps its server reads not ready although `devServer.command` starts it. The word stands beside `ready: false` in the whole status and, being short, in the answer of `codebook_status` too ({@link leanStatusOf}). Called for the root app and for each app below it by the readers of both adapters' readiness.
 * @param gapCount - How many gaps the app has.
 * @param scriptForm - The state of its script; anything but `accepted` is one of the gaps.
 * @returns `startableWith` for that app, and nothing for every other.
 * @example startableWithOf(1, 'refused') // => { startableWith: 'devServer.command' }
 * @example startableWithOf(2, 'refused') // => {}
 */
export function startableWithOf(
  gapCount: number,
  scriptForm: 'accepted' | 'refused' | 'absent' | undefined,
): { startableWith?: typeof DEV_SERVER_STARTABLE_WITH } {
  return gapCount === 1 && (scriptForm === 'refused' || scriptForm === 'absent')
    ? { startableWith: DEV_SERVER_STARTABLE_WITH }
    : {}
}
