import type { ConfiguredOperationRecord } from '../configuredStudySchemas'

/** Words one answer of a visit. */
const wordsOfHop = ({
  status,
  from = 'Another site',
  to = 'another site',
}: NonNullable<ConfiguredOperationRecord['redirects']>[number]): string =>
  `${from} answered with status ${status} and sent the browser to ${to}`

/**
 * Words where the application sent the visitor, as the browser reported it.
 *
 * Why it exists: a replay shows the page that came, and only the answer in between says that another one was asked for.
 * Called by {@link projectReplayOperations} for the operation that led there, and by {@link momentNotesOf} for a pause in the project's proxy.
 * @param redirects - The redirects of one operation's visit.
 * @returns One text; `undefined` without a redirect.
 * @example redirectWordsOf([{ status: 307, from: '/orders', to: '/sign-in' }]) // => '/orders answered with status 307 and sent the browser to /sign-in'
 */
export function redirectWordsOf(
  redirects: ConfiguredOperationRecord['redirects'],
): string | undefined {
  return redirects?.length ? redirects.map(wordsOfHop).join('; ') : undefined
}
