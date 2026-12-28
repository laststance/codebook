import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import { isSameFileInAnyCase } from '../utils/isSameFileInAnyCase'
import { isViteServedCopyOfSource } from '../utils/isViteServedCopyOfSource'
import { loadedServerPathsOf } from '../utils/loadedServerPathsOf'
import { moduleLoadedInOtherCase } from '../utils/moduleLoadedInOtherCase'
import { readViteServedModule } from '../utils/readViteServedModule'
import { VITE_DEV_ADAPTER } from '../viteDevAdapter'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  JOINS_LETTER_CASES,
  leadsOtherLettersToOneFile,
  TELLS_LETTER_CASES_APART,
} from './utils/leadsOtherLettersToOneFile'
import { recordedRunInService } from './utils/recordedRunInService'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  servedModuleOf,
  startLetterCaseViteServer,
} from './utils/startLetterCaseViteServer'
import {
  sendPageRequest,
  viteServerHit,
  viteServerRunHarness,
} from './utils/viteServerRunHarness'

const OPERATION_ACTION = 'repository-operation'
const chooseTheme: RepositoryOperation = {
  kind: 'click',
  title: 'Choose the theme',
  selector: 'button[type=submit]',
}
/** Stands in for a file system that leads every spelling to one file. */
const joinsLetterCases = (): boolean => true
/** Stands in for a file system on which the two names are two files, or only one of them exists. */
const tellsLetterCasesApart = (): boolean => false

const showNames: RepositoryOperation = {
  ...chooseTheme,
  title: 'Show the names',
}

/**
 * Opens a Vite run whose stop lies in `src/theme.ts`, while the page loads that file as `/src/Theme.ts` and executes the module served under that name.
 * The stop is sealed by the real adapter from a dev server that answers each spelling with bytes of its own.
 * @param context - The test.
 * @param options - `pageRunsAs` is the name the page runs the file by; `refusedName` is one the dev server fails for; `stopAfter` is the operation (of two) the stop follows, for a test that loads the file itself after the start; `secondStop` declares another stop at column 7 of the same line, after the same operation; `harness` holds further options of the harness.
 */
async function themeLoadedInCapitals(
  context: TestContext,
  options: {
    pageRunsAs?: string
    refusedName?: string
    stopAfter?: 1 | 2
    secondStop?: boolean
    harness?: Parameters<typeof configuredRuntimeHarness>[3]
  } = {},
) {
  let folder = ''
  const pageRunsAs = options.pageRunsAs ?? 'src/Theme.ts'
  const server = await startLetterCaseViteServer(
    context,
    () => folder,
    options.refusedName,
  )
  const additionalStops = options.secondStop
    ? [
        {
          line: 1,
          column: 7,
          inspections: [
            { path: 'enabled', mode: 'value' as const, required: true },
          ],
        },
      ]
    : []
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    additionalStops,
    {
      adapter: 'vite-dev',
      realSourceRoot: true,
      pageLoadsFirstFileAs: pageRunsAs,
      operations: {
        operations: options.stopAfter
          ? [showNames, chooseTheme]
          : [chooseTheme],
        stopOperations: [
          options.stopAfter ?? 1,
          ...additionalStops.map(() => options.stopAfter ?? 1),
        ],
      },
      ...options.harness,
      sealBundle: async (request) => {
        folder = await realpath(request.workspace)
        return VITE_DEV_ADAPTER.readBundle({
          ...request,
          workspace: folder,
          ownedOrigin: server.origin,
        })
      },
    },
  )
  const text = await readFile(join(harness.directory, 'src/theme.ts'), 'utf8')
  harness.replaceExecutedModule(servedModuleOf(text, `/${pageRunsAs}`))
  return { harness, server }
}

// Protects from: the learner's click in an app on a Mac, where the file system takes a path in other letters: the page loads src/app.tsx as /src/App.tsx, and the run said that the page had not loaded the file and went on without its stop.
test('a page stop pauses in a file the page loaded under another letter case, and its replay names the file as it is on disk', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(
      context,
      async () => (await themeLoadedInCapitals(context)).harness,
    )
  const { run } = harness

  // Act
  await service.performAction({
    ...receipt,
    action: OPERATION_ACTION,
    key: 'choose',
  })
  await waitUntil(() => run.view().status === 'paused-browser', 'the page stop')
  const [pause] = run.view().snapshots
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await service.stop(receipt)
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  await library.saveStudy(archive)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  assert.deepEqual([...run.view().failures], [])
  assert.equal(run.view().stopsNotReached, undefined)
  assert.equal(run.view().finalOutcome, 'demonstrated')
  assert.match(pause!.source.scriptUrl!, /\/src\/Theme\.ts$/)
  assert.equal(pause!.source.line, 1)
  assert.equal(pause!.debugger?.frames[0]?.source?.name, 'src/theme.ts')
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.equal(reopened.observations.length, 1)
})

// Value: protects=a question about two places of one file that the page loaded in other letters: both stops pause in the module the page runs; fails_when=only the first stop is sealed again, or the seal of one undoes the other's, so the second one is given up as not loaded or ends the run as changed after sealing; why_new=every other test here declares one stop; seam=the runtime harness with the real Vite seal over a loopback server, on a file system without letter case; no_claim=js-debug's own binding (measured by hand, native check)
test('two stops in one file the page loaded under another letter case both pause in it', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const { harness, server } = await themeLoadedInCapitals(context, {
    secondStop: true,
  })
  const { run } = harness
  await run.prepare()
  run.action('choose', OPERATION_ACTION)
  const first = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the first stop',
  )

  // Act
  await run.continue('browser', first.pause)
  await waitUntil(() => run.view().snapshots.length === 2, 'the second stop')
  await run.continue('browser', run.view().snapshots.at(-1)!.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')

  // Assert
  assert.deepEqual([...run.view().failures], [])
  assert.equal(run.view().stopsNotReached, undefined)
  assert.deepEqual(
    [...run.view().snapshots].map(({ source }) => [
      source.scriptUrl,
      source.column,
    ]),
    [
      [`${server.origin}/src/Theme.ts`, 1],
      [`${server.origin}/src/Theme.ts`, 7],
    ],
  )
})

// Protects from: a run on Linux, or on a Mac volume that tells letter cases apart, that takes another file for the learner's.
test('a file whose name differs in letter case only is another file where the file system tells them apart', async (context) => {
  // Arrange
  if (await leadsOtherLettersToOneFile())
    return context.skip(JOINS_LETTER_CASES)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-case-')))
  context.after(() => removeTestFolder(root))
  await writeFile(join(root, 'app.ts'), 'export const small = 1\n')
  await writeFile(join(root, 'App.ts'), 'export const capital = 1\n')

  // Act
  const loaded = moduleLoadedInOtherCase(
    {
      scriptUrl: 'http://127.0.0.1:3010/app.ts',
      sourcePath: join(root, 'app.ts'),
    },
    'http://localhost:3010/App.ts',
  )

  // Assert
  assert.equal(loaded, undefined)
})

// Protects from: the page's module of a file being missed because of its letters, or another module being taken for it, on every operating system.
test('the page module of a file in other letters is told by the file system, never by its letters alone', () => {
  // Arrange
  const sealed = {
    scriptUrl: 'http://127.0.0.1:3010/src/%5Bid%5D/app.tsx',
    sourcePath: '/repo/web/src/[id]/app.tsx',
  }
  const loadedFrom = (address: string, isSameFile = joinsLetterCases) =>
    moduleLoadedInOtherCase(sealed, address, isSameFile)

  // Act
  const inOtherLetters = loadedFrom(
    'http://localhost:3010/src/[id]/App.tsx?t=17',
  )
  const others = [
    // Two files on this file system.
    loadedFrom('http://localhost:3010/src/[id]/App.tsx', tellsLetterCasesApart),
    // The sealed module itself.
    loadedFrom('http://localhost:3010/src/[id]/app.tsx'),
    // Another file, another server, another module of the file, a script of the browser.
    loadedFrom('http://localhost:3010/src/[id]/Apps.tsx'),
    loadedFrom('http://localhost:3999/src/[id]/App.tsx'),
    loadedFrom('http://localhost:3010/src/[id]/App.tsx?raw'),
    loadedFrom('chrome-extension://abc/src/App.tsx'),
    loadedFrom(''),
  ]
  const ofBuiltLibrary = moduleLoadedInOtherCase(
    {
      scriptUrl: 'http://127.0.0.1:3010/lib/dist/index.js',
      sourcePath: '/repo/lib/src/index.ts',
    },
    'http://localhost:3010/lib/dist/Index.js',
    joinsLetterCases,
  )

  // Assert
  assert.deepEqual(inOtherLetters, {
    path: '/repo/web/src/[id]/App.tsx',
    url: 'http://127.0.0.1:3010/src/[id]/App.tsx',
    origin: 'http://127.0.0.1:3010',
  })
  assert.deepEqual(others, [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ])
  assert.equal(ofBuiltLibrary, undefined)
})

// Protects from: a server stop whose breakpoint stands under a name js-debug knows no module by, and a page pause in the page's copy of that file failing the run.
test('the server and the page name a file in other letters only where the file system leads both names to it', () => {
  // Arrange
  const scripts = [
    '/repo/src/db.ts',
    'file://other-host/repo/src/db.ts',
    '/repo/src/Db.ts?tss-serverfn-split',
    '/repo/src/dbs.ts',
  ]
  const place = {
    inApp: 'src/db.ts',
    inRepository: 'web/src/db.ts',
    appFolder: '/repo/web',
    repositoryFolder: '/repo',
  }
  const address = 'http://localhost:3010/src/Db.ts'
  const outsideApp = 'http://localhost:3010/@fs/repo/web/src/Db.ts'

  // Act
  const answers = [joinsLetterCases, tellsLetterCasesApart].map(
    (isSameFile) => ({
      server: loadedServerPathsOf(scripts, '/repo/src/db.ts', isSameFile),
      page: isViteServedCopyOfSource(address, place, isSameFile),
      outside: isViteServedCopyOfSource(outsideApp, place, isSameFile),
      path: isSameFileInAnyCase('/repo/A.ts', '/repo/a.ts', isSameFile),
      other: isSameFileInAnyCase('/repo/b.ts', '/repo/a.ts', isSameFile),
    }),
  )

  // Assert
  assert.deepEqual(answers, [
    {
      server: ['/repo/src/db.ts', '/repo/src/Db.ts'],
      page: true,
      outside: true,
      path: true,
      other: false,
    },
    {
      server: ['/repo/src/db.ts'],
      page: false,
      outside: false,
      path: false,
      other: false,
    },
  ])
})

// Protects from: a stop refused with "differs from its sealed bundle", because the module was read from the name on disk and the page runs the one Vite wrote for the other name.
test('a module is sealed from the address the page loaded it at and named by that path', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-case-')))
  context.after(() => removeTestFolder(root))
  const text = 'export const theme = "dark"\n'
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src/theme.ts'), text)
  const server = await startLetterCaseViteServer(context, () => root)

  // Act
  const { bundle } = await readViteServedModule(
    root,
    server.origin,
    { path: 'src/theme.ts', hash: sha256(text), line: 1, column: 1 },
    new AbortController().signal,
    'src/theme.ts',
    1,
    undefined,
    {
      path: join(root, 'src/Theme.ts'),
      url: `${server.origin}/src/Theme.ts`,
      origin: server.origin,
    },
  )

  // Assert
  assert.deepEqual(server.asked, ['/src/Theme.ts'])
  assert.equal(bundle.javascript, servedModuleOf(text, '/src/Theme.ts'))
  assert.equal(bundle.scriptUrl, `${server.origin}/src/Theme.ts`)
  assert.equal(bundle.sourcePath, join(root, 'src/Theme.ts'))
  assert.deepEqual(JSON.parse(bundle.sourceMap).sources, [
    join(root, 'src/Theme.ts'),
  ])
})

// Protects from: a learner told that a line did not run, when the page holds two modules of one file and the line ran in the other one.
test('a page stop that was not reached names the second copy of its file that the page loaded', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const { harness, server } = await themeLoadedInCapitals(context)
  const { run } = harness
  harness.suppressInputPause()
  await run.prepare()
  run.action('choose', OPERATION_ACTION)
  await waitUntil(
    () => run.view().operations?.[0]?.ack === 'yes',
    'the acknowledged click',
  )

  // Act
  harness.announceScript('second-copy', `${server.origin}/src/theme.ts`)
  harness.advance(20_000)
  await waitUntil(() => run.view().status === 'completed', 'the result')

  // Assert
  assert.equal(
    run.view().stopsNotReached?.[0]?.reason,
    'Declared stop src/theme.ts:1 was not reached in the 20 s after operation 1 was accepted. The file was loaded as src/theme.ts, which is a module of its own: the breakpoint stood in src/Theme.ts only, so the line may have run there. Write every import of the file as it is named on disk, then start again.',
  )
  assert.deepEqual([...run.view().failures], [])
  await run.stop()
})

// Protects from: the same project's server side: Vite's process loads src/server/notes.ts as src/server/Notes.ts, and the stop in the server code the click reaches is never hit.
test('a server stop pauses in a file the Vite server loaded under another letter case', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const harness = await viteServerRunHarness(context)
  const loadedPath = join(
    await realpath(harness.directory),
    'src/server/Notes.ts',
  )
  harness.server!.announceScript('entry-render', loadedPath)
  harness.run.action('add', OPERATION_ACTION)
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the page stop',
  )
  const breakpointPaths = harness.server!.breakpointPaths()
  await harness.run.continue(
    'browser',
    harness.run.view().snapshots.at(-1)!.pause,
  )
  harness.serves(await sendPageRequest(harness, '9', 'POST', '/api/notes'))

  // Act
  await viteServerHit(harness, { file: 'src/server/Notes.ts' })
  await waitUntil(
    () => harness.run.view().status === 'paused-server',
    'the server stop',
  )

  // Assert
  assert.deepEqual([...harness.run.view().failures], [])
  assert.ok(breakpointPaths.includes(loadedPath))
  assert.equal(harness.run.view().snapshots.at(-1)?.participant, 'server')
})

// Protects from: a learner told only that the server line did not run, when the click made Vite load the file under the other name after the breakpoint was set.
test('a server stop whose file the Vite server loads under another letter case only after the click names that module', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const harness = await viteServerRunHarness(context)
  harness.run.action('add', OPERATION_ACTION)
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the page stop',
  )
  await harness.run.continue(
    'browser',
    harness.run.view().snapshots.at(-1)!.pause,
  )

  // Act
  harness.server!.announceScript(
    'loaded-by-the-click',
    join(await realpath(harness.directory), 'src/server/Notes.ts'),
  )
  harness.advance(20_000)
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the result of the run',
  )

  // Assert
  assert.match(
    harness.run.view().stopsNotReached?.[0]?.reason ?? '',
    / The file was loaded as src\/server\/Notes\.ts, which is a module of its own: the breakpoint stood in src\/server\/notes\.ts only, so the line may have run there\. Write every import of the file as it is named on disk, then start again\./,
  )
  assert.deepEqual([...harness.run.view().failures], [])
})

// Protects from: a run that ends with "differs from its sealed bundle" after Vite's dependency optimizer reloaded the page, because the stops were sealed again under the name on disk.
test('a page stop pauses in the file as the page loaded it after the page was reloaded during its entry load', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const { harness } = await themeLoadedInCapitals(context, {
    harness: { reloadDuringEntryLoad: true },
  })
  const { run } = harness

  // Act
  await run.prepare()
  run.action('choose', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'paused-browser', 'the page stop')

  // Assert
  assert.match(run.view().snapshots[0]!.source.scriptUrl!, /\/src\/Theme\.ts$/)
  assert.ok(
    run
      .view()
      .events.some(
        ({ type, detail }) =>
          type === 'source.resealed' &&
          JSON.parse(JSON.stringify(detail)).generation === 1,
      ),
  )
  await run.stop()
})

for (const { order, pageRunsAs, firstCopy } of [
  {
    order: 'the name on disk, then the other one',
    pageRunsAs: 'src/Theme.ts',
    firstCopy: 'src/theme.ts',
  },
  {
    order: 'the other name, then the one on disk',
    pageRunsAs: 'src/theme.ts',
    firstCopy: 'src/Theme.ts',
  },
])
  // Protects from: a stop that stands in the copy the editor sets no breakpoint in: it sends every breakpoint of the file under the name the debugger announced last.
  test(`of two copies of a file the stop stands in the one the page loaded last: ${order}`, async (context) => {
    // Arrange
    if (!(await leadsOtherLettersToOneFile()))
      return context.skip(TELLS_LETTER_CASES_APART)
    const { harness, server } = await themeLoadedInCapitals(context, {
      pageRunsAs,
      stopAfter: 2,
    })
    const { run } = harness
    harness.withholdStopModules()
    await run.prepare()

    // Act: both come at once, before the first one is sealed.
    harness.announceScript('first-copy', `${server.origin}/${firstCopy}`)
    harness.announceScript('actual', `${server.origin}/${pageRunsAs}`)
    run.action('show', OPERATION_ACTION)
    await waitUntil(
      () => run.view().operations?.[0]?.state === 'done',
      'the first operation',
    )
    run.action('choose', OPERATION_ACTION)
    await waitUntil(
      () => ['paused-browser', 'failed'].includes(run.view().status),
      'the page stop',
    )

    // Assert
    assert.deepEqual([...run.view().failures], [])
    assert.equal(
      run.view().snapshots[0]?.source.scriptUrl,
      `${server.origin}/${pageRunsAs}`,
    )
    await run.stop()
  })

// Protects from: a run that ends without a reason the chat can act on, when Vite answers the page's name of the file and fails for Codebook.
test('a module that cannot be read under the name the page used ends the run and names the address', async (context) => {
  // Arrange
  if (!(await leadsOtherLettersToOneFile()))
    return context.skip(TELLS_LETTER_CASES_APART)
  const { harness, server } = await themeLoadedInCapitals(context, {
    refusedName: '/src/Theme.ts',
  })

  // Act
  await assert.rejects(harness.run.prepare())

  // Assert
  const [failure] = harness.run.view().failures
  assert.match(
    failure ?? '',
    /^VITE_SEAL_FAILED: Declared stop src\/theme\.ts:1 cannot be sealed: /,
  )
  assert.ok(failure?.includes(`${server.origin}/src/Theme.ts`))
  assert.equal(harness.inputsSeen(), 0)
})
