import {
  LARAVEL_ADAPTER,
  OPERATION_LIMIT_BEFORE_SEVERAL_PAGES,
} from '../constants'

/** What of a version 3 configuration names a page, or counts for it. */
type PageDeclarations = {
  adapter: string
  afterOperation: number
  page?: string
  additionalStops?: readonly { afterOperation: number; page?: string }[]
  operations?: readonly { page?: string }[]
}

/** The adapters whose page may load anew between two operations. */
const PAGE_OPERATION_ADAPTERS: ReadonlySet<string> = new Set([
  'next-dev-webpack',
  'vite-dev',
])

/** Spells a field as the help does. @example fieldNameOf(['operations', 2, 'page']) // => 'configuration.operations[2].page' */
function fieldNameOf(path: readonly (string | number)[]): string {
  return path.reduce<string>(
    (name, step) =>
      typeof step === 'number' ? `${name}[${step}]` : `${name}.${step}`,
    'configuration',
  )
}

/** Why a stop cannot name its page, or nothing. Called by {@link pageIssuesOf} for each stop that names one. */
function stopIssueOf(
  adapter: string,
  afterOperation: number,
  field: string,
): string | undefined {
  if (adapter !== 'next-dev-webpack')
    return `page is declared at ${field} on a stop under adapter "${adapter}", but only a next-dev-webpack stop names its page: there Next builds each page on its own. Omit it; ${adapter === 'vite-dev' ? 'a stop under vite-dev is found in every module the page loads, and an operation may name its page.' : 'the stop is found in the code the entry page loads.'}`
  return afterOperation === 0
    ? `page is declared at ${field} on a stop with afterOperation 0, but the entry load opens the page of entryPath only; omit page there, or declare the operation that leads to the page.`
    : undefined
}

/**
 * Words why a configuration cannot name a page where it does, or declares more operations than its adapter takes.
 *
 * Why it exists: a stop of a later page needs a server that builds each page on its own, and an operation that expects another page needs an adapter that follows a page load; anywhere else the field would promise what the run cannot do.
 * Called by {@link validatePages}, so nothing has started when it refuses.
 * @param configuration - A parsed version 3 configuration.
 * @returns One entry per refused field: its path and the sentence; none for a configuration without `page` and with few operations.
 * @example pageIssuesOf({ adapter: 'next-dev-webpack', afterOperation: 0, page: '/orders' }) // => [{ path: ['page'], message: 'page is declared at configuration.page on a stop with afterOperation 0, …' }]
 */
export function pageIssuesOf({
  adapter,
  afterOperation,
  page,
  additionalStops = [],
  operations = [],
}: PageDeclarations): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = []
  const stops = [
    { path: ['page'], page, afterOperation },
    ...additionalStops.map((stop, index) => ({
      path: ['additionalStops', index, 'page'],
      page: stop.page,
      afterOperation: stop.afterOperation,
    })),
  ]
  for (const stop of stops) {
    if (stop.page === undefined) continue
    const message = stopIssueOf(
      adapter,
      stop.afterOperation,
      fieldNameOf(stop.path),
    )
    if (message) issues.push({ path: stop.path, message })
  }
  if (!PAGE_OPERATION_ADAPTERS.has(adapter))
    for (const [index, operation] of operations.entries())
      if (operation.page !== undefined)
        issues.push({
          path: ['operations', index, 'page'],
          message: `page is declared at ${fieldNameOf(['operations', index, 'page'])} under adapter "${adapter}", but only next-dev-webpack and vite-dev follow a page load between two operations; omit it: a change of the route inside the page is followed as it is. Only a page that loads anew in the middle needs two runs, the first ending with the operation that loads it.`,
        })
  if (
    adapter === LARAVEL_ADAPTER &&
    operations.length > OPERATION_LIMIT_BEFORE_SEVERAL_PAGES
  )
    issues.push({
      path: ['operations'],
      message: `A laravel-dev run declares up to ${OPERATION_LIMIT_BEFORE_SEVERAL_PAGES} operations; ${operations.length} are declared.`,
    })
  return issues
}
