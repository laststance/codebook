import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  laravelRepositoryConfigSchema,
  operationsRepositoryConfigSchema,
} from '../repositoryConfigSchemas'
import { configuredStops } from '../utils/configuredStops'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { laravelStudy } from './utils/laravelStudy'

const CONFIGURATION = createOperationsStudy().configuration

/** Reads a changed configuration and answers its issues, each with its path. */
function issuesOf(change: Record<string, unknown>): string[] {
  const parsed = operationsRepositoryConfigSchema.safeParse({
    ...CONFIGURATION,
    ...change,
  })
  return parsed.success
    ? []
    : parsed.error.issues.map(
        ({ path, message }) => `${path.join('.')}: ${message}`,
      )
}

const CLICK = { kind: 'click', title: 'Open', selector: '#open' }

// Value: protects=a chat can say which page a stop and an operation belong to, by path and by route; fails_when=the field is refused, or the first stop loses it on its way to the run
test('a Next run names the page of its stops and operations', () => {
  // Arrange
  const declared = {
    ...CONFIGURATION,
    page: '/bookings/17',
    operations: [
      { ...CLICK, page: '/' },
      { ...CLICK, title: 'Edit', page: '/bookings/[id]' },
      { ...CLICK, title: 'Send' },
      { ...CLICK, title: 'Close' },
    ],
  }

  // Act
  const configuration = operationsRepositoryConfigSchema.parse(declared)

  // Assert
  assert.equal(configuredStops(configuration)[0]?.source.line, 1)
  assert.deepEqual(
    configuredStops(configuration).map((stop) =>
      'page' in stop ? stop.page : undefined,
    ),
    ['/bookings/17', undefined, undefined],
  )
  assert.deepEqual(
    configuration.operations?.map(({ page }) => page),
    ['/', '/bookings/[id]', undefined, undefined],
  )
})

for (const { says, change, issues } of [
  {
    says: 'a page with a query',
    change: { page: '/bookings?day=1' },
    issues: ['page: Name the page by its path, without a query.'],
  },
  {
    says: 'a page of a stop at the entry load',
    change: {
      participant: 'server',
      afterOperation: 0,
      page: '/bookings',
    },
    issues: [
      'page: page is declared at configuration.page on a stop with afterOperation 0, but the entry load opens the page of entryPath only; omit page there, or declare the operation that leads to the page.',
    ],
  },
  {
    says: 'a page of a stop in a Vite run',
    change: {
      adapter: 'vite-dev',
      page: '/bookings',
      additionalStops: [],
    },
    issues: [
      'page: page is declared at configuration.page on a stop under adapter "vite-dev", but only a next-dev-webpack stop names its page: there Next builds each page on its own. Omit it; a stop under vite-dev is found in every module the page loads, and an operation may name its page.',
    ],
  },
  {
    says: 'a page of an operation in a plain page',
    change: {
      adapter: 'static-page',
      afterOperation: 1,
      operations: [{ ...CLICK, page: '/about.html' }],
      additionalStops: [],
    },
    issues: [
      'operations.0.page: page is declared at configuration.operations[0].page under adapter "static-page", but only next-dev-webpack and vite-dev follow a page load between two operations; omit it: a change of the route inside the page is followed as it is. Only a page that loads anew in the middle needs two runs, the first ending with the operation that loads it.',
    ],
  },
])
  // Value: protects=a chat learns from the refusal which field to change, before anything started; fails_when=the field is taken and has no effect, or the refusal names no field
  test(`a run refuses ${says} and names the field`, () => {
    // Act
    const answer = issuesOf(change)

    // Assert
    assert.deepEqual(answer, issues)
  })

// Value: protects=a page of a Vite application may load anew between two operations; fails_when=the field is refused there
test('a Vite run names the page of an operation', () => {
  // Act
  const issues = issuesOf({
    adapter: 'vite-dev',
    afterOperation: 1,
    operations: [{ ...CLICK, page: '/bookings/[id]' }],
    additionalStops: [],
  })

  // Assert
  assert.deepEqual(issues, [])
})

// Value: protects=a study of a Laravel page stays one that every Codebook of its format opens; fails_when=a ninth operation is taken and saved in format 33
test('a run of a Laravel page refuses a ninth operation', () => {
  // Arrange
  const operations = Array.from({ length: 9 }, (_, index) => ({
    ...CLICK,
    title: `Open ${index}`,
  }))

  // Act
  const parsed = laravelRepositoryConfigSchema.safeParse({
    ...laravelStudy().configuration,
    operations,
  })

  // Assert
  assert.deepEqual(
    parsed.error?.issues.map(({ message }) => message),
    ['A laravel-dev run declares up to 8 operations; 9 are declared.'],
  )
})

for (const [says, page] of [
  ['the way Express writes a parameter', '/orders/:id'],
  ['a star', '/files/*'],
  ['an open bracket', '/orders/[id'],
] as const)
  // Value: protects=a chat that writes a pattern as another router does learns it before anything is sent; fails_when=the pattern is taken for a path that no address ever shows
  test(`a page written with ${says} is refused with the form to write`, () => {
    // Act
    const issues = issuesOf({ operations: [{ ...CLICK, page }] })

    // Assert
    assert.ok(
      issues.includes(
        'operations.0.page: Write a changing part of the path in square brackets, as in /orders/[id].',
      ),
      issues.join('\n'),
    )
  })
