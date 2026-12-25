import assert from 'node:assert/strict'
import { test } from 'node:test'

import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { declaresViteServerStop } from '../utils/declaresViteServerStop'

/** A stop in the server code of the same click. */
const SERVER_STOP = {
  participant: 'server',
  source: {
    path: 'src/routes/api/notes/+server.ts',
    hash: 'b'.repeat(64),
    line: 12,
    column: 3,
  },
  anchorIndex: 1,
  inspections: [{ path: 'title', mode: 'value', required: true }],
  afterOperation: 1,
}

/**
 * A valid version 3 `vite-dev` configuration with a page stop and a server stop after one click; the caller replaces fields.
 * @example configuration({ packageRoot: 'apps/web' }).packageRoot // => 'apps/web'
 */
function configuration(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: 3,
    adapter: 'vite-dev',
    book: { bookId: 'notes', revision: 1, nodeId: 'save', anchorIndex: 0 },
    source: {
      path: 'src/routes/+page.svelte',
      hash: 'a'.repeat(64),
      line: 9,
      column: 5,
    },
    participant: 'browser',
    afterOperation: 1,
    before: [{ kind: 'visible', selector: '#title' }],
    after: [{ kind: 'text', selector: '#status', equals: 'Saved' }],
    operations: [{ kind: 'click', title: 'Save', selector: '#save' }],
    inspections: [{ path: 'title', mode: 'value', required: true }],
    additionalStops: [SERVER_STOP],
    ...extra,
  }
}

/** The issues the live schema gives an input as `path: message` lines, or `accepted`. */
function issuesOf(input: unknown): string {
  const result = liveRepositoryConfigSchema.safeParse(input)
  return result.success
    ? 'accepted'
    : result.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('\n')
}

// Protects from: a click whose server half cannot be asked for, because the schema sends every Vite server stop to `apiServer`.
test('a vite-dev run accepts a page stop and a server stop after the same click, at the root and below it', () => {
  // Arrange
  const root = configuration()
  const nested = configuration({
    packageRoot: 'apps/web',
    source: { ...SERVER_STOP.source, path: 'apps/web/src/page.ts' },
  })
  // Act
  const issues = [issuesOf(root), issuesOf(nested)]
  // Assert
  assert.deepEqual(issues, ['accepted', 'accepted'])
})

// Protects from: a stop that is armed for the entry page's server render, which no run pauses, and then waits until its deadline.
test('a server stop of a vite-dev run with afterOperation 0 is refused and names the way to observe a load function', () => {
  // Arrange
  const input = configuration({
    participant: 'server',
    source: SERVER_STOP.source,
    afterOperation: 0,
    additionalStops: undefined,
  })
  // Act
  const issues = issuesOf(input)
  // Assert
  assert.equal(
    issues,
    'afterOperation: afterOperation 0 is declared at configuration.afterOperation, but a server stop of a vite-dev run needs an operation: the server render of the entry page is not paused (API 1.67). Declare the operation whose request runs the line, for example a click on a link that loads its data from the server, and afterOperation 1 or more.',
  )
})

// Protects from: a server stop in a file no server runs as code, such as a stylesheet or a component's markup, which is armed, waits for the click and only then fails.
test('a server stop in a file that is no JavaScript or TypeScript is refused before the start, and every form of those is accepted', () => {
  // Arrange
  const inFile = (path: string): string =>
    issuesOf(
      configuration({
        additionalStops: [
          { ...SERVER_STOP, source: { ...SERVER_STOP.source, path } },
        ],
      }),
    )
  // Act
  const refused = [
    'src/routes/+page.svelte',
    'src/App.vue',
    'src/data/notes.json',
    'src/app.css',
    'src/lib.rs',
  ].map(inFile)
  const accepted = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map(
    (extension) => inFile(`src/server/notes.${extension}`),
  )
  // Assert
  assert.equal(
    refused[0],
    'additionalStops.0.source.path: A server stop of a vite-dev run lies in a JavaScript or TypeScript file; src/routes/+page.svelte is declared at configuration.additionalStops.0.source.path. Declare participant "browser" for a stop in a component\'s page code, or stop in the server module it calls.',
  )
  assert.deepEqual(
    refused.map((issues) => issues.includes('A server stop of a vite-dev run')),
    [true, true, true, true, true],
  )
  assert.deepEqual([...new Set(accepted)], ['accepted'])
})

// Protects from: a run on a packed library whose server would still load the published one.
test('a server stop beside library is refused on a vite-dev run', () => {
  // Arrange
  const input = configuration({
    packageRoot: 'examples/basic',
    source: { ...SERVER_STOP.source, path: 'examples/basic/src/main.ts' },
    library: { packageRoot: 'packages/core' },
  })
  // Act
  const issues = issuesOf(input)
  // Assert
  assert.equal(
    issues,
    'library: A server stop and library cannot be declared on one vite-dev run: the page and the server would run two copies of the library. Declare the library run with browser stops, or the server stop without library.',
  )
})

// Protects from: a page-only run, or a run with its own API process, taking the debugger and the study format of a server stop in the dev server.
test('only a vite-dev run with a server stop and no apiServer counts as a run with server code of the dev server', () => {
  // Arrange
  const inputs = {
    pageAndServer: configuration(),
    pageOnly: configuration({ additionalStops: undefined }),
    withApi: configuration({
      source: { ...SERVER_STOP.source, path: 'src/page.ts' },
      apiServer: { packageRoot: 'api', entry: 'src/index.ts', port: 5200 },
      additionalStops: [
        {
          ...SERVER_STOP,
          source: { ...SERVER_STOP.source, path: 'api/src/notes.ts' },
        },
      ],
    }),
  }
  // Act
  const answers = Object.entries(inputs).map(([name, input]) => [
    name,
    declaresViteServerStop(liveRepositoryConfigSchema.parse(input)),
  ])
  // Assert
  assert.deepEqual(answers, [
    ['pageAndServer', true],
    ['pageOnly', false],
    ['withApi', false],
  ])
})
