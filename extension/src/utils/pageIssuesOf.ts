import {
  LARAVEL_ADAPTER,
  OPERATION_LIMIT_BEFORE_SEVERAL_PAGES,
  type OperationKind,
} from '../constants'
import type { Participant } from '../domainTypes'

/** What of a stop names a page, or the copy of its file that the project's proxy runs. */
type DeclaredStop = {
  participant: Participant
  afterOperation: number
  page?: string
  runsIn?: 'proxy'
}

/** What of an operation names a page. */
type DeclaredOperation = { kind: OperationKind; page?: string; path?: string }

/** A refused field and the sentence that says why. */
type FieldIssue = { path: (string | number)[]; message: string }

/** What of a version 3 configuration names a page, or counts for it. */
type PageDeclarations = DeclaredStop & {
  adapter: string
  additionalStops?: readonly DeclaredStop[]
  operations?: readonly DeclaredOperation[]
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

/** Why a stop cannot name its page, or nothing. Called by {@link pageIssuesOf} for each stop. */
function stopIssueOf(
  adapter: string,
  { afterOperation, page }: DeclaredStop,
  field: string,
): string | undefined {
  if (page === undefined) return undefined
  if (adapter !== 'next-dev-webpack')
    return `page is declared at ${field} on a stop under adapter "${adapter}", but only a next-dev-webpack stop names its page: there Next builds each page on its own. Omit it; ${adapter === 'vite-dev' ? 'a stop under vite-dev is found in every module the page loads, and an operation may name its page.' : 'the stop is found in the code the entry page loads.'}`
  return afterOperation === 0
    ? `page is declared at ${field} on a stop with afterOperation 0, but the entry load opens the page of entryPath only; omit page there, or declare the operation that leads to the page.`
    : undefined
}

/** Why a stop cannot stand in the project's proxy, or nothing. Called by {@link pageIssuesOf} for each stop. @example guardIssueOf('next-dev-webpack', { participant: 'server', afterOperation: 1, runsIn: 'proxy' }, 'configuration.runsIn') // => 'configuration.runsIn is "proxy", so the stop has to name the page …' */
function guardIssueOf(
  adapter: string,
  { participant, afterOperation, page, runsIn }: DeclaredStop,
  field: string,
): string | undefined {
  if (runsIn === undefined) return undefined
  if (adapter !== 'next-dev-webpack')
    return `${field} is declared under adapter "${adapter}", but only a Next application has a proxy or middleware file; omit it.`
  if (participant !== 'server')
    return `${field} is "proxy", which runs on the server: declare participant "server" for the stop.`
  // At the load of the first page that page is the one.
  return page === undefined && afterOperation !== 0
    ? `${field} is "proxy", so the stop has to name the page whose request it guards (page), with afterOperation 1 or more: the operation that leads there, for example one of kind "open".`
    : undefined
}

/**
 * Words why an operation cannot open an address where it does, one entry per refused operation.
 * The operation after it has to name its page: the application can answer the address with another page than the one that was asked for, and an input must never land there.
 * Called by {@link pageIssuesOf}.
 * @example openIssuesOf('vite-dev', [{ kind: 'open' }, { kind: 'click' }]) // => [{ path: ['operations', 1, 'page'], message: 'configuration.operations[1] follows an operation that opens an address, …' }]
 */
function openIssuesOf(
  adapter: string,
  operations: NonNullable<PageDeclarations['operations']>,
): FieldIssue[] {
  return operations.flatMap((operation, index) => {
    if (operation.kind !== 'open') return []
    return [
      ...issuesOfAddress(adapter, operation, index),
      ...issuesOfWhatFollows(operations[index + 1], index + 1),
    ].slice(0, 1)
  })
}

/** Words why an operation cannot open its address: the adapter does not follow it, or it names a page to stand on or a route pattern. Called by {@link openIssuesOf}. */
function issuesOfAddress(
  adapter: string,
  { page, path }: DeclaredOperation,
  index: number,
): FieldIssue[] {
  const name = fieldNameOf(['operations', index])
  if (!PAGE_OPERATION_ADAPTERS.has(adapter))
    return [
      {
        path: ['operations', index, 'kind'],
        message: `${name} opens an address under adapter "${adapter}", but only next-dev-webpack and vite-dev follow a page load between two operations. To show what the page does when it loads again, end the run with an operation of the application that loads it (a plain link, a sent form); a run that starts at the address (entryPath) begins in an empty browser.`,
      },
    ]
  if (page !== undefined)
    return [
      {
        path: ['operations', index, 'page'],
        message: `${name} opens an address and acts on no page; omit page there. The page that comes is named on the operation after it.`,
      },
    ]
  // A query may hold brackets: `/orders?filter[status]=paid`.
  return path?.split(/[?#]/)[0]?.includes('[')
    ? [
        {
          path: ['operations', index, 'path'],
          message: `${name}.path is a route pattern, but only an address can be opened: write the path of one page. A record whose number is not known before the run is opened by a link of the application.`,
        },
      ]
    : []
}

/** Words why an operation cannot follow one that opens an address: it does not say on which page it acts. Called by {@link openIssuesOf}. */
function issuesOfWhatFollows(
  next: DeclaredOperation | undefined,
  index: number,
): FieldIssue[] {
  return next && next.kind !== 'open' && next.page === undefined
    ? [
        {
          path: ['operations', index, 'page'],
          message: `${fieldNameOf(['operations', index])} follows an operation that opens an address, so it has to name the page it acts on (page): the application can answer an address with another page, a sign-in page for example.`,
        },
      ]
    : []
}

/**
 * Words why a configuration cannot name a page or open an address where it does, or declares more operations than its adapter takes.
 *
 * Why it exists: a stop of a later page needs a server that builds each page on its own, and an operation that expects another page needs an adapter that follows a page load; anywhere else the field would promise what the run cannot do.
 * Called by {@link validatePages}, so nothing has started when it refuses.
 * @param configuration - A parsed version 3 configuration.
 * @returns One entry per refused field: its path and the sentence; none for a configuration without `page` and with few operations.
 * @example pageIssuesOf({ adapter: 'next-dev-webpack', participant: 'server', afterOperation: 0, page: '/orders' }) // => [{ path: ['page'], message: 'page is declared at configuration.page on a stop with afterOperation 0, …' }]
 */
export function pageIssuesOf({
  adapter,
  participant,
  afterOperation,
  page,
  runsIn,
  additionalStops = [],
  operations = [],
}: PageDeclarations): FieldIssue[] {
  const issues: FieldIssue[] = []
  const stops = [
    { path: [], stop: { participant, afterOperation, page, runsIn } },
    ...additionalStops.map((stop, index) => ({
      path: ['additionalStops', index],
      stop,
    })),
  ]
  for (const { path, stop } of stops) {
    const pagePath = [...path, 'page']
    const guardPath = [...path, 'runsIn']
    const pageIssue = stopIssueOf(adapter, stop, fieldNameOf(pagePath))
    const guardIssue = guardIssueOf(adapter, stop, fieldNameOf(guardPath))
    if (pageIssue) issues.push({ path: pagePath, message: pageIssue })
    if (guardIssue) issues.push({ path: guardPath, message: guardIssue })
  }
  if (!PAGE_OPERATION_ADAPTERS.has(adapter))
    for (const [index, operation] of operations.entries())
      if (operation.page !== undefined)
        issues.push({
          path: ['operations', index, 'page'],
          message: `page is declared at ${fieldNameOf(['operations', index, 'page'])} under adapter "${adapter}", but only next-dev-webpack and vite-dev follow a page load between two operations; omit it: a change of the route inside the page is followed as it is. Only a page that loads anew in the middle needs two runs, the first ending with the operation that loads it.`,
        })
  issues.push(...openIssuesOf(adapter, operations))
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
