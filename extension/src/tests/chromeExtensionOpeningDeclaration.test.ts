import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { StudyError } from '../errors'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { parseChromeExtensionConfiguration } from '../utils/parseChromeExtensionConfiguration'
import { startContentScriptHostServer } from '../utils/startContentScriptHostServer'

import {
  baselineConfiguration,
  baselineExtensionFiles,
  createRepositoryFixture,
  parsedBaseline,
} from './utils/chromeExtensionFixture'

/** Parses a raw configuration and returns the sentence it is refused with. */
function refusalOf(overrides: Record<string, unknown>): string {
  try {
    parseChromeExtensionConfiguration(baselineConfiguration(overrides))
  } catch (error) {
    assert.ok(error instanceof StudyError)
    return error.message
  }
  throw new assert.AssertionError({ message: 'the configuration was accepted' })
}

const PAGE_STOP = { path: 'popup/popup.js', line: 2, context: 'page' }

// Value: protects=a chat names the operation whose code a stop is in, the opening included; fails_when=0 is refused, or the number is dropped on the way to the debugger, so the stop pauses in any operation; no_claim=when the debugger takes the stop (chromeExtensionDebuggerOperations.test.ts)
test('a stop carries the operation it names from the declaration to the debugger', async (context) => {
  // Arrange
  const repositoryRoot = await createRepositoryFixture(
    context,
    baselineExtensionFiles(),
  )
  const configuration = parsedBaseline({
    stops: [
      { ...PAGE_STOP, afterClick: 0 },
      { path: 'background/lib.js', line: 2, context: 'service-worker' },
    ],
  })
  // Act
  const run = await resolveChromeExtensionRun({ repositoryRoot, configuration })
  // Assert
  assert.deepEqual(
    run.stops.map((stop) => [
      stop.index,
      'afterClick' in stop,
      stop.afterClick,
    ]),
    [
      [1, true, 0],
      [2, false, undefined],
    ],
  )
})

for (const { overrides, sentence, label } of [
  {
    label: 'a stop after an operation that is not declared',
    overrides: { stops: [{ ...PAGE_STOP, afterClick: 2 }] },
    sentence: /there are 1 clicks; afterClick names one of them, or 0/,
  },
  {
    label: 'a stop at the opening of a content script’s page',
    overrides: {
      surface: { kind: 'content-script' },
      observe: { kind: 'text', selector: 'h1' },
      stops: [
        {
          path: 'content.js',
          line: 1,
          context: 'content-script',
          afterClick: 0,
        },
      ],
    },
    sentence: /reached by a \{ kind: "reload" \} action/,
  },
  {
    label: 'a page behind something that is no popup',
    overrides: {
      surface: { kind: 'page', path: 'popup/popup.html' },
      tab: { title: 'An article' },
    },
    sentence: /tab is the page that a popup opens over/,
  },
  {
    label: 'a title for a page that has its own',
    overrides: { tab: { pagePath: 'article.html', title: 'An article' } },
    sentence: /a page of the repository has its own title/,
  },
]) {
  // Value: protects=a chat learns what to change instead of a run that never reaches its stop; fails_when=the declaration is accepted and does nothing, or the refusal does not say why; no_claim=the other fields of a declaration
  test(`the declaration refuses ${label} and says why`, () => {
    // Arrange, Act
    const message = refusalOf(overrides)
    // Assert
    assert.match(message, sentence)
  })
}

// Value: protects=two stops at one place stay one question at a time, also when they name different operations; fails_when=the second one is accepted and the shared breakpoint shows only one of them; no_claim=stops at different places
test('two stops at the same place are refused also when they name different operations', async (context) => {
  // Arrange
  const repositoryRoot = await createRepositoryFixture(
    context,
    baselineExtensionFiles(),
  )
  const configuration = chromeExtensionConfigSchema.parse(
    baselineConfiguration({
      stops: [
        { ...PAGE_STOP, afterClick: 0 },
        { ...PAGE_STOP, afterClick: 1 },
      ],
    }),
  )
  // Act
  const refusal = await resolveChromeExtensionRun({
    repositoryRoot,
    configuration,
  }).then(
    () => undefined,
    (error: { code: string }) => error.code,
  )
  // Assert
  assert.equal(refusal, 'STOP_DUPLICATE')
})

// Value: protects=the page behind the popup carries the declared title as text: one with markup in it runs nothing; fails_when=the title is put into the page unescaped, or the default title of a content script's page shows; no_claim=what a popup makes of the title
test('the page that Codebook makes behind a popup has the declared title, as text', async (context) => {
  // Arrange
  const repositoryRoot = await createRepositoryFixture(
    context,
    baselineExtensionFiles(),
  )
  const run = await resolveChromeExtensionRun({
    repositoryRoot,
    configuration: parsedBaseline({
      tab: { title: 'Bread & <script>alert(1)</script>' },
    }),
  })
  assert.ok(run.tab)
  const server = await startContentScriptHostServer(run.tab.hostPage)
  context.after(() => server.close())
  // Act
  const html = await (await fetch(server.url)).text()
  // Assert
  assert.match(
    html,
    /<title>Bread &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/,
  )
  assert.equal(html.includes('<script>'), false)
  assert.equal(run.tab.path, undefined)
})

// Value: protects=a page of the repository behind the popup is the very file that was checked at the start: it is served and watched like the other files of the run; fails_when=its change during the run goes unnoticed, or a path outside the repository is served; no_claim=the files beside the page (startContentScriptHostServer.test.ts)
test('a page of the repository behind the popup is served and pinned, and one outside is refused', async (context) => {
  // Arrange
  const repositoryRoot = await createRepositoryFixture(context, {
    ...baselineExtensionFiles(),
    'pages/article.html': '<title>An article</title>\n',
  })
  // Act
  const run = await resolveChromeExtensionRun({
    repositoryRoot,
    configuration: parsedBaseline({ tab: { pagePath: 'pages/article.html' } }),
  })
  const refusal = await resolveChromeExtensionRun({
    repositoryRoot,
    configuration: parsedBaseline({ tab: { pagePath: '../article.html' } }),
  }).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(run.tab?.path, 'pages/article.html')
  assert.equal(run.tab?.hostPage.pathname, '/pages/article.html')
  assert.equal(
    join(repositoryRoot, 'pages/article.html') in run.pinnedHashes,
    true,
  )
  assert.match(String(refusal), /^configuration\.tab\.pagePath/)
})
