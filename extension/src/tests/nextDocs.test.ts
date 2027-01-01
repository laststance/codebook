import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ERROR_RECOVERY } from '../errors'
import { NEXT_QUICK_START_CONFIGURATION } from '../nextHelp'
import { NEXT_REFUSAL_CODES } from '../nextRefusals'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { readResource } from '../resources'
import { nextBundlerOf } from '../utils/nextBundlerOf'

import { createHarness } from './helpers'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** The rule for the bundler of a Next app, word for word; the help and the README must both carry it. */
const BUNDLER_SENTENCE =
  'Codebook starts your Next app with the bundler that its own `dev` script starts: Turbopack for most apps from Next 16 on, webpack where the script or an earlier Next chooses it.'

/** The parts of the help these tests read; every other key is left unread. */
type RepositoryBrowserHelp = Record<string, unknown> & {
  startHere?: string
  nextQuickStart?: {
    prerequisites: string[]
    callOrder: string[]
    configuration: unknown
  }
  nextSupport?: {
    supportedNext: string
    pagesStops: string[]
    notStoppable: string[]
    bundler: { rule: string; stillOnWebpack: string[] }
    preparation: string
    unsupported: string[]
    fastRefresh: string
    setupBudget: string
  }
  nextRefusals?: Record<
    string,
    { anchor: string; meaning: string; recovery: string }
  >
  operationsErrorCodes?: { codes: Record<string, unknown> }
  serverRenderErrors?: { codes: Record<string, unknown> }
  viteRefusals?: Record<string, unknown>
  reactScriptsQuickStart?: { refusals: Record<string, unknown> }
  expoWebQuickStart?: { refusals: Record<string, unknown> }
  staticPageQuickStart?: { refusals: Record<string, unknown> }
  nextReverseProxy?: { refusals: { code: string } }
}

/**
 * Reads `codebook://help/repository-browser` from a fresh service, as an agent reads it.
 * @param context - The test context, which closes the harness after the test.
 * @returns The parsed help object.
 * @example
 * const help = await readRepositoryBrowserHelp(context) // => { startHere: '…', viteQuickStart: {…}, … }
 */
async function readRepositoryBrowserHelp(
  context: TestContext,
): Promise<RepositoryBrowserHelp> {
  const harness = await createHarness()
  context.after(() => harness.close())
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/all',
  )
  return JSON.parse('text' in resource ? resource.text : '{}')
}

/**
 * Reads the packaged README's Next section: from its heading to the next second-level heading.
 * @returns The section text, or an empty text when the heading is missing.
 * @example
 * await readNextReadmeSection() // => '## Explain a browser interaction in a Next.js app\n\nThe quick start …'
 */
async function readNextReadmeSection(): Promise<string> {
  const readme = await readFile(join(__dirname, '../../README.md'), 'utf8')
  const start = readme.indexOf(
    '\n## Explain a browser interaction in a Next.js app\n',
  )
  if (start === -1) return ''
  const end = readme.indexOf('\n## ', start + 1)
  return readme.slice(start + 1, end === -1 ? undefined : end)
}

/**
 * Reads the packaged README's API 1.12 compatibility note: from "API 1.12 was additive too" to the API 1.11 note after it.
 * @returns The note, or an empty text when either end is missing.
 * @example
 * await readApi112ReadmeNote() // => 'API 1.12 was additive too: it adds Next Pages Router pages to the `next-dev-webpack` adapter …'
 */
async function readApi112ReadmeNote(): Promise<string> {
  const readme = await readFile(join(__dirname, '../../README.md'), 'utf8')
  const start = readme.indexOf('API 1.12 was additive too')
  const end = readme.indexOf('API 1.11 was additive', start)
  return start === -1 || end === -1 ? '' : readme.slice(start, end)
}

/**
 * Reads the 1.12 line of the `API_VERSION` doc comment in `src/constants.ts` (tests run from `dist/tests`).
 * @returns The line, or an empty text when the doc has no 1.12 line.
 * @example
 * await readApi112VersionDoc() // => ' * 1.12 is additive: Next Pages Router pages on the `next-dev-webpack` adapter …'
 */
async function readApi112VersionDoc(): Promise<string> {
  const constants = await readFile(
    join(__dirname, '../../src/constants.ts'),
    'utf8',
  )
  return constants.split('\n').find((line) => line.startsWith(' * 1.12 ')) ?? ''
}

// protects=an agent that copies the Next quick start and fills its placeholders is not refused for its shape, and its run uses the bundler of the app's own dev script; fails_when=the schema changes a field and the help keeps the old example, or the example has a form that keeps a run on webpack, such as version 1 or a stop in the load of the first page; no_claim=that the placeholders name real sources
test('a run that copies the Next quick start is taken by the schema and starts on Turbopack', () => {
  // Arrange
  const configuration = JSON.parse(
    JSON.stringify(NEXT_QUICK_START_CONFIGURATION),
  )
  // Act
  const parsed = liveRepositoryConfigSchema.parse(configuration)
  const { bundler } = nextBundlerOf(
    { bundler: 'turbopack', reason: 'The dev script runs `next dev`.' },
    { nextVersion: '16.5.3' },
    { configuration: parsed, libraryStopFiles: [] },
  )
  // Assert
  assert.equal(parsed.adapter, 'next-dev-webpack')
  assert.equal(parsed.version, 3)
  assert.equal(bundler, 'turbopack')
})

// protects=every refusal code a Next Pages run can answer has its own section in the help, whose anchor the recovery text names and whose recovery is the one the error carries; fails_when=a code is added to NEXT_REFUSAL_CODES without a help section, or the help's recovery drifts from ERROR_RECOVERY; no_claim=the wording of the recovery
test('the repository-browser help has one anchor section for every Next refusal code', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  // Act
  const refusals = help.nextRefusals ?? {}
  // Assert
  assert.deepEqual(Object.keys(refusals), [
    'NEXT_UNSUPPORTED_SETTING',
    'NEXT_ENTRY_REDIRECTED',
    'NEXT_ROUTE_NOT_COMPILED',
    'NEXT_ROUTE_CONFLICT',
    'NEXT_ROUTE_NOT_FOUND',
    'NEXT_PAGE_NOT_FOUND',
    'NEXT_SERVER_ONLY_STOP',
    'NEXT_STOP_NOT_SEALED',
    'NEXT_SETUP_DEADLINE',
  ])
  for (const code of NEXT_REFUSAL_CODES) {
    assert.equal(
      refusals[code]?.anchor,
      `codebook://help/repository-browser#${code}`,
    )
    assert.equal(refusals[code]?.recovery, ERROR_RECOVERY[code])
    assert.ok((refusals[code]?.meaning.length ?? 0) > 0)
  }
})

// protects=an agent that follows a "See codebook://help/repository-browser#<CODE>" link in any help text lands on a section of the help; fails_when=a recovery names an anchor that neither the Next nor the Vite refusal sections hold; no_claim=anchors of other help resources
test('every repository-browser anchor the help names resolves to a refusal section of the help', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  const sections = new Set([
    ...Object.keys(help.nextRefusals ?? {}),
    ...Object.keys(help.viteRefusals ?? {}),
    ...Object.keys(help.reactScriptsQuickStart?.refusals ?? {}),
    ...Object.keys(help.expoWebQuickStart?.refusals ?? {}),
    ...Object.keys(help.staticPageQuickStart?.refusals ?? {}),
    ...Object.keys(help.operationsErrorCodes?.codes ?? {}),
    ...Object.keys(help.serverRenderErrors?.codes ?? {}),
    // The reverse proxy section holds one refusal code with a row per reason
    ...(help.nextReverseProxy ? [help.nextReverseProxy.refusals.code] : []),
  ])
  // Act
  const named = [
    ...JSON.stringify(help).matchAll(
      /codebook:\/\/help\/repository-browser#([A-Z_]+)/g,
    ),
  ].map((match) => match[1])
  // Assert
  assert.ok(named.includes('NEXT_SETUP_DEADLINE'))
  assert.deepEqual(
    named.filter((code) => !sections.has(code ?? '')),
    [],
  )
})

// protects=an agent that read the help before Cycle 0065 still finds every section it knew, and the start-here sentence leads; fails_when=a key is dropped or renamed, or startHere no longer comes first; no_claim=the content of the keys
test('the repository-browser help keeps its existing top keys and leads with startHere', async (context) => {
  // Arrange / Act
  const help = await readRepositoryBrowserHelp(context)
  // Assert
  assert.deepEqual(Object.keys(help), [
    'startHere',
    'viteQuickStart',
    'viteSupport',
    'viteFirstRun',
    'viteRefusals',
    'vitePackageRoot',
    'viteApiServer',
    'viteServerStops',
    'viteLibrary',
    'reactScriptsQuickStart',
    'staticPageQuickStart',
    'expoWebQuickStart',
    'devServer',
    'nextQuickStart',
    'nextSupport',
    'nextRefusals',
    'nextPackageRoot',
    'nextReverseProxy',
    'operationsQuickStart',
    'operationsDeclare',
    'operationsSeveralPages',
    'operationsPress',
    'operationsSecrets',
    'operationsErrorCodes',
    'routeHandlerQuickStart',
    'routeHandlerStops',
    'apiRouteStops',
    'serverRenderQuickStart',
    'serverRenderMigration',
    'serverRenderErrors',
    'savedSession',
    'pageRequests',
    'profile',
    'configurationSchema',
    'entry',
    'additionalStops',
    'inspections',
    'sourceBinding',
    'initialState',
    'sequence',
    'serverAnswer',
    'recovery',
    'retainedFormats',
  ])
})

// protects=an agent reading the help first is sent from codebook_status to the quick start of its app (Next, App or Pages, or Vite); fails_when=startHere stops naming either quick start, the adapters readiness or routerKind; no_claim=that the agent follows it
test('startHere sends a Next app to nextQuickStart and a Vite app to viteQuickStart', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  // Act
  const startHere = help.startHere ?? ''
  // Assert
  assert.ok(startHere.startsWith('Read codebook_status first'))
  assert.ok(startHere.includes('profiles[].prerequisites.adapters'))
  assert.ok(startHere.includes('routerKind'))
  assert.ok(
    startHere.includes(
      'nextQuickStart for a Next app (App Router or Pages Router)',
    ),
  )
  assert.ok(startHere.includes('viteQuickStart for a Vite app'))
})

// Value: protects=a learner and a chat read the same rule for the bundler of a Next app; fails_when=either copy is reworded or dropped; no_claim=the choice itself (nextBundlerOf)
test('the rule for the bundler of a Next app is in the help and the README word for word', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  // Act
  const readme = await readFile(join(__dirname, '../../README.md'), 'utf8')
  // Assert
  assert.ok(help.nextSupport?.bundler.rule.startsWith(`${BUNDLER_SENTENCE} `))
  assert.ok(readme.includes(BUNDLER_SENTENCE))
})

// Value: protects=neither the help nor the README tells a learner that a run needs webpack once Codebook follows it on Turbopack, and neither leaves one out; fails_when=an entry of FORMS_ON_WEBPACK goes or comes and the README keeps its list; no_claim=what each form is (nextBundlerOf)
test('the README names exactly the runs that still need webpack', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  const section = await readNextReadmeSection()
  // Act
  const listed =
    /for as long as the installed Next has it: ((?:[^.]|\.(?=\d))+)\./.exec(
      section,
    )?.[1] ?? ''
  // Assert
  assert.deepEqual(
    listed.replaceAll('`', '').split('; '),
    help.nextSupport?.bundler.stillOnWebpack,
  )
})

// protects=the Next quick start tells an agent to stop the learner's own next dev, to have skipped preparation run first, and that the start receipt is no success; fails_when=a prerequisite or the poll step is dropped, or the call order changes; no_claim=the agent follows it
test('the Next quick start gives the prerequisites, the call order and the poll after the receipt', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  const expectedStepStarts = [
    'codebook_status: ',
    'codebook://help/repository-browser (this help): ',
    'codebook_sources, then codebook_source: ',
    'codebook_publish_book: ',
    'codebook_start: ',
    'Poll the run resource it names until the run reads ready, or a failed state with an error code',
    'codebook_action repository-operation: ',
    'At each pause read inspectionUri and sourceUri',
  ]
  // Act
  const prerequisites = help.nextQuickStart?.prerequisites ?? []
  const callOrder = help.nextQuickStart?.callOrder ?? []
  // Assert
  assert.equal(prerequisites.length, 4)
  assert.ok(
    prerequisites[0]?.startsWith(
      'Stop your own next dev for this workspace first',
    ),
  )
  assert.ok(prerequisites[0]?.includes('PREREQUISITE_MISSING'))
  assert.ok(prerequisites[1]?.includes('a run replaces a production build'))
  assert.ok(prerequisites[2]?.includes('dependencies are installed'))
  assert.ok(prerequisites[3]?.includes('from the workspace root'))
  assert.ok(prerequisites[3]?.includes('Codebook never runs it'))
  assert.equal(callOrder.length, expectedStepStarts.length)
  expectedStepStarts.forEach((start, index) =>
    assert.ok(callOrder[index]?.startsWith(start), `step ${index + 1}`),
  )
  assert.ok(
    callOrder[4]?.endsWith(
      'the answer is a receipt with a run id, not success.',
    ),
  )
})

// protects=the help states which Pages code can stop, which cannot (with the code each gives), the unsupported settings with their codes, the setup budget and the supported Next; fails_when=any of these limits leaves nextSupport; no_claim=the run enforces them (the run tests)
test('the Next support section names the stoppable Pages code, the server-only limits, the unsupported settings and the setup budget', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  // Act
  const support = help.nextSupport
  // Assert
  assert.ok(support)
  assert.ok(support.supportedNext.startsWith('Next 13.5 or later'))
  assert.equal(support.pagesStops.length, 3)
  assert.ok(support.pagesStops[0]?.includes('pageExtensions'))
  assert.ok(
    support.notStoppable[0]?.startsWith(
      'Pages server-side code no stop can pause in this version: _document, and,',
    ),
  )
  assert.ok(support.notStoppable[0]?.includes('NEXT_SERVER_ONLY_STOP'))
  assert.ok(
    support.notStoppable[0]?.includes('otherwise with NEXT_STOP_NOT_SEALED'),
  )
  assert.ok(support.notStoppable[1]?.includes('next/dynamic'))
  assert.ok(support.notStoppable[2]?.startsWith('Server components'))
  assert.ok(support.preparation.includes('never runs scripts.dev'))
  assert.ok(support.preparation.includes('preparation.envSettings'))
  assert.ok(support.unsupported[0]?.startsWith('basePath, i18n routing'))
  assert.ok(support.unsupported[0]?.includes('NEXT_UNSUPPORTED_SETTING'))
  assert.equal(support.unsupported.length, 1)
  assert.ok(support.fastRefresh.includes('SOURCE_CHANGED'))
  assert.ok(
    support.setupBudget.startsWith(
      'Preparation has 300 s in all, with no override',
    ),
  )
})

// protects=the packaged README reads in the order Issue 166 fixed (the run, before starting, the refusals) and opens with the quick start's place; fails_when=a heading is renamed, reordered or dropped, or the first sentence stops naming the help and its nextQuickStart key; no_claim=the rest of the README
test('the README explains a Next run, then what to do before starting, then the refusals, leading with the quick start', async () => {
  // Arrange
  const section = await readNextReadmeSection()
  // Act
  const headings = section.split('\n').filter((line) => /^#{2,3} /.test(line))
  const firstSentence = section.split('\n\n')[1]?.split('. ')[0] ?? ''
  // Assert
  assert.deepEqual(headings, [
    '## Explain a browser interaction in a Next.js app',
    '### Before starting',
    '### When Codebook cannot verify a stop',
  ])
  assert.ok(firstSentence.includes('`nextQuickStart`'))
  assert.ok(firstSentence.includes('`codebook://help/repository-browser`'))
})

// protects=a learner who meets any Next refusal code finds it explained in the packaged README's Next section; fails_when=a code of NEXT_REFUSAL_CODES has no sentence there; no_claim=the sentence's wording
test('every Next refusal code is named by a sentence of the README Next section', async () => {
  // Arrange
  const section = await readNextReadmeSection()
  // Act
  const unnamed = NEXT_REFUSAL_CODES.filter(
    (code) => !section.includes(`\n- \`${code}\`: `),
  )
  // Assert
  assert.deepEqual(unnamed, [])
})

// protects=the README states the redirect rule (final path named, query values redacted, the learner's question decides), the server-side and next/dynamic limits, the status fields and the plain next dev App case; fails_when=one of them leaves the Next section; no_claim=the run behaves so (the run tests)
test('the README Next section states the redirect rule, the stop limits, the status fields and the plain next dev App case', async () => {
  // Arrange
  const section = await readNextReadmeSection()
  // Act
  const redirect =
    section
      .split('\n')
      .find((line) => line.startsWith('- `NEXT_ENTRY_REDIRECTED`: ')) ?? ''
  // Assert
  assert.ok(redirect.includes('names the final path'))
  assert.ok(redirect.includes('query and fragment values redacted'))
  assert.ok(redirect.includes('only when your question is about that page'))
  assert.ok(
    section.includes(
      'a browser stop in code that runs only on the server cannot pause in the browser',
    ),
  )
  assert.ok(section.includes('`_document` is not supported in this version'))
  assert.ok(
    section.includes('a `next/dynamic` module is, which cannot be sealed'),
  )
  assert.ok(section.includes('sets a `basePath`, `i18n` routing'))
  assert.ok(section.includes('a custom `distDir` inside the app'))
  assert.ok(section.includes('custom `pageExtensions`'))
  assert.ok(section.includes('`nextRouters: ["app", "pages"]`'))
  assert.ok(
    section.includes('adds `routerKind` (`app`, `pages`, `both` or `none`'),
  )
  assert.ok(section.includes('`preparation`: its `status` reads `skipped`'))
  assert.ok(
    section.includes('its `envSettings` names the environment settings'),
  )
  assert.ok(
    section.includes(
      'An App Router project whose `dev` script is plain `next dev` runs with the bundler its Next starts with by itself: Turbopack from Next 16 on',
    ),
  )
})

// protects=skill 1.0.58 routes Pages Router pages to next-dev-webpack, re-reads the help when the nextRouters marker changes, relays a refusal's code and recovery without an unrelated stop, and says saved only after the save; fails_when=any of these rules leaves the browser paragraph; no_claim=how a chat follows it
test('the bundled skill routes Pages Router pages to the Next adapter and re-reads the help when nextRouters changes', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  // Act
  const paragraph =
    skill.split('\n\n').find((part) => part.startsWith('**Browser runs.**')) ??
    ''
  // Assert
  assert.ok(
    paragraph.includes(
      '`next-dev-webpack` for Next, App Router and Pages Router pages alike',
    ),
  )
  assert.ok(
    paragraph.includes(
      "Read that help again whenever the profile's `nextRouters` in `codebook_status` differs from the list you remember.",
    ),
  )
  assert.ok(
    paragraph.includes(
      "with its `code` and the recovery that code's section in that help gives",
    ),
  )
  assert.ok(
    paragraph.includes(
      'never move a stop to unrelated code to make a run succeed',
    ),
  )
  assert.ok(
    paragraph.includes(
      'Say the learning is saved only once its save has completed, never while it is still saving.',
    ),
  )
})

// protects=the browser route forbidding edits of the learner's project to make a run reach its stops, not only to make it start; fails_when=the rule goes back to "to make a run start", which a chat read as allowing edits of page code and API constants once the run had started; why_new=N65 Cursor trial (Cycle 0065): Grok 4.6 High edited the page's padding and the API's page size so a declared click would land; no_claim=how a chat follows it
test('the bundled skill forbids editing the project to make a browser run start or reach its stops', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  // Act
  const paragraph =
    skill.split('\n\n').find((part) => part.startsWith('**Browser runs.**')) ??
    ''
  // Assert
  assert.ok(
    paragraph.includes(
      "Never edit the project's files, config or scripts to make a run start or reach its stops, not even temporarily or with a plan to restore them, and not after the learner agrees to continue; when the page itself keeps the declared action from happening (an automatic load that races the click, for example), tell the learner what blocks it and offer only choices that change no project file: another declared action or stop, another page, or explaining what the run did observe.",
    ),
  )
})

// Value: protects=a client or skill reading the API 1.12 note learns that every repository-browser click, App Router and Vite runs included, now scrolls a target outside the viewport to its middle before the click (1.11 read it as obscured); fails_when=the README note or the API_VERSION doc says App Router and Vite runs are unchanged, or stops naming the scroll; why_new=Cycle 0066 task 4 (Cycle 0065 review and CodeRabbit CLI round 5: the note contradicted the click step); seam=README and constants.ts text; no_claim=the run scrolls so (configuredDomExpression tests)
test('the API 1.12 note in the README and the API_VERSION doc names the below-the-fold scroll of every repository-browser click', async () => {
  // Arrange
  const readmeNote = await readApi112ReadmeNote()
  const versionDoc = await readApi112VersionDoc()
  // Act
  const notes = [readmeNote, versionDoc]
  // Assert
  assert.ok(
    readmeNote.includes(
      "API 1.12 also changes the click of every `repository-browser` run, App Router and Vite runs included: a click target whose centre lies outside the visible page is first scrolled to the middle of the viewport before the click, so the page's own scroll and visibility handlers run before it, where API 1.11 read such a target as obscured (`click-target-obscured`); App Router and Vite runs are otherwise unchanged.",
    ),
  )
  assert.ok(
    versionDoc.includes(
      'It also changes the click of every `repository-browser` run, App Router and Vite runs included: a click target whose centre lies outside the viewport is first scrolled to the middle of the viewport, where 1.11 read it as obscured (`click-target-obscured`); App Router and Vite runs are otherwise unchanged.',
    ),
  )
  assert.deepEqual(
    notes.filter((note) =>
      note.includes('App Router and Vite runs are unchanged'),
    ),
    [],
  )
})

// Value: protects=a client reading the API 1.12 note expects nextRoute only where the runtime sets it, for a Next run in a workspace with a Pages folder, and not for a Next run without one; fails_when=the README note or the API_VERSION doc says every Next run's resource names its nextRoute; why_new=Cycle 0066 task 5 (Cycle 0065 review: runtime.ts documents nextRoute absent without a Pages folder; D4, the docs follow the runtime); seam=README and constants.ts text; no_claim=the run resource omits it (run tests)
test('the API 1.12 note in the README and the API_VERSION doc name nextRoute only for a Next run in a workspace with a Pages folder', async () => {
  // Arrange
  const readmeNote = await readApi112ReadmeNote()
  const versionDoc = await readApi112VersionDoc()
  // Act
  const notes = [readmeNote, versionDoc]
  // Assert
  assert.ok(
    readmeNote.includes(
      'the resource of a Next run in a workspace with a Pages folder (`pages/` or `src/pages/`) names its `nextRoute` once its entry path is resolved (router, route and, for a Pages route, its source file), while a Next run in a workspace without a Pages folder has no `nextRoute`',
    ),
  )
  assert.ok(
    versionDoc.includes(
      'the resource of a Next run in a workspace with a Pages folder names its `nextRoute` (not a Next run in a workspace without one)',
    ),
  )
  assert.deepEqual(
    notes.filter((note) =>
      note.includes("a Next run's resource names its `nextRoute`"),
    ),
    [],
  )
})

// Value: protects=an agent reading the help or the README learns that a Next run in a workspace with a Pages folder answers NEXT_SETUP_DEADLINE at its early steps, before its route is known, not only a Pages Router run, and that an App-resolved run's deadline has no Next code; fails_when=the help's NEXT_SETUP_DEADLINE meaning, nextSupport.setupBudget or the README bullet says only a Pages Router run answers that code; why_new=Cycle 0066 task 6 (Cycle 0065 review: setupDeadlineText names the code for a Pages-capable run whose entry is not yet resolved as App); seam=help resource and README text; no_claim=the run decides so (nextPagesRun tests)
test('the help and the README say a Next run in a workspace with a Pages folder answers NEXT_SETUP_DEADLINE at its early steps, before its route is known', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  const section = await readNextReadmeSection()
  // Act
  const meaning = help.nextRefusals?.NEXT_SETUP_DEADLINE?.meaning ?? ''
  const setupBudget = help.nextSupport?.setupBudget ?? ''
  const readmeBullet =
    section
      .split('\n')
      .find((line) => line.startsWith('- `NEXT_SETUP_DEADLINE`: ')) ?? ''
  // Assert
  assert.ok(
    meaning.startsWith(
      'A Next run in a workspace with a Pages folder (pages/ or src/pages/) did not get ready within the 300 s setup budget, at its early steps (starting Next, waiting for the server to answer the entry page, reading the route manifests), before its route is known, and at every step once its entry path resolved as a Pages route; once its entry path resolved as an App route, as in a workspace without a Pages folder, the deadline carries no Next code (the failure reads Repository setup deadline exceeded). The message names the step it reached',
    ),
  )
  assert.equal(
    setupBudget,
    "Preparation has 300 s in all, with no override: starting Next, the route manifests, sealing the stops, the browser and the page router. The server's work on the entry page comes on top, up to 900 s. A Next run in a workspace with a Pages folder (pages/ or src/pages/) past either is refused with NEXT_SETUP_DEADLINE at its early steps (starting Next, waiting for the server to answer the entry page, reading the route manifests), before its route is known, and at every step once its entry path resolved as a Pages route; any other Next run past either fails with Repository setup deadline exceeded, with no Next code.",
  )
  assert.ok(
    readmeBullet.startsWith(
      '- `NEXT_SETUP_DEADLINE`: a Next run in a workspace with a Pages folder (`pages/` or `src/pages/`) did not get ready within 5 minutes, at its early steps (starting Next, waiting for the server to answer the entry page, reading the route manifests), before its route is known, or at any step once its entry path resolved as a Pages route (once it resolved as an App route, as in a workspace without a Pages folder, the run fails with "Repository setup deadline exceeded" and no Next code), and the message names the step it reached',
    ),
  )
  assert.ok(
    readmeBullet.endsWith(
      'It also ends a run whose server lived and did not answer the entry page in 15 minutes, which count apart from the 5; the message then gives the last line that the server printed.',
    ),
  )
})

// Value: protects=a chat whose Pages run hit the setup deadline tells the learner the recovery the run gave for the step it reached (a retry, a corrected entryPath, the input selector, or reading the history first), as the help's NEXT_SETUP_DEADLINE meaning says, not the section's general retry; fails_when=skill 1.0.59's browser paragraph or the README's skill bullet stops naming the run's own recovery for NEXT_SETUP_DEADLINE; why_new=Cycle 0066 task 8 (Cycle 0065 review: the skill worded the deadline recovery differently from the help's per-step recovery); seam=the skill's references/browser-and-server-runs.md, help resource and README text; no_claim=how a chat follows it
test('the bundled skill relays the recovery the run gives for NEXT_SETUP_DEADLINE, the per-step recovery the help names', async (context) => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const help = await readRepositoryBrowserHelp(context)
  const section = await readNextReadmeSection()
  // Act
  const paragraph =
    skill.split('\n\n').find((part) => part.startsWith('**Browser runs.**')) ??
    ''
  const meaning = help.nextRefusals?.NEXT_SETUP_DEADLINE?.meaning ?? ''
  // Assert
  assert.ok(paragraph.includes('NEXT_SETUP_DEADLINE'))
  assert.ok(paragraph.includes("`recovery` of the run resource's `error`"))
  assert.ok(meaning.includes('The recovery the run gives fits that step'))
  assert.ok(
    section.includes(
      "- **What the bundled skill does (1.0.61).** The chat sends a question about a Pages Router page to `next-dev-webpack` as it does for an App Router page, tells you a refusal's code with the recovery of that code's section in the help (for `NEXT_SETUP_DEADLINE`, the recovery the run itself gives for the step it reached: one retry, a corrected `entryPath`, the input selector, or reading the captured history first),",
    ),
  )
})

// Value: protects=an agent reading the help learns which Pages server stops are refused as NEXT_SERVER_ONLY_STOP (an API route, _document, a version 2 run, each with its details) and that a counted predev or delegated pre<name> script depends on the package manager that runs it (npm, Yarn 1, Bun, pnpm by version and .npmrc setting, never Yarn 2 and later) with a note when that is unknown; fails_when=the NEXT_SERVER_ONLY_STOP meaning, nextSupport.notStoppable or nextSupport.preparation keep the Cycle 0065 wording, or the preparation sentence omits Bun, a delegated script's pre<name>, the pnpm default or the value of the .npmrc setting; why_new=Cycle 0066 integration (lane C changed tasks 7 and 9, whose help sentences went stale) and task 46 (the sentence named neither Bun nor a delegated pre<name>); seam=help resource text; no_claim=the run and the readiness decide so (nextPagesRun and repositoryAdapterReadiness tests)
test('the help says a Pages server stop is refused as server-only and that a predev or a delegated pre script counts only when the package manager that runs it runs pre scripts', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  // Act
  const meaning = help.nextRefusals?.NEXT_SERVER_ONLY_STOP?.meaning ?? ''
  const notStoppable = help.nextSupport?.notStoppable?.[0] ?? ''
  const preparation = help.nextSupport?.preparation ?? ''
  const quickStartPreparation = help.nextQuickStart?.prerequisites[3] ?? ''
  // Assert
  assert.ok(
    meaning.includes(
      'A server stop (participant server) in _document: _document is not supported in this version, and the refusal comes before the development server starts (details.sideEffects none)',
    ),
  )
  assert.ok(
    meaning.endsWith(
      "A server stop in a configuration version 2 Pages run: the page's data functions and the code they call take a server stop only in version 3 (details.requiredVersion 3; serverRenderQuickStart.configurationPagesEntryRender, Codebook 0.2.74.0 and API 1.17 or later).",
    ),
  )
  assert.ok(
    notStoppable.endsWith(
      'a server stop in a version 2 Pages run is refused with NEXT_SERVER_ONLY_STOP naming configuration version 3.',
    ),
  )
  assert.ok(
    preparation.includes(
      'statements before next dev (and a predev script, or the pre<name> script of a script that dev runs through npm run, pnpm, yarn or bun run, when the package manager that runs it runs pre scripts: npm, Yarn 1 and Bun do, pnpm 9 or later by default, pnpm 7 and 8 only with enable-pre-post-scripts=true in an .npmrc, and Yarn 2 and later never) are skipped,',
    ),
  )
  assert.ok(
    preparation.includes(
      '(one more when a counted pre script may or may not run because the package manager or its version is unknown)',
    ),
  )
  assert.ok(
    quickStartPreparation.includes(
      '(statements before next dev in package.json scripts.dev, a predev script, or the pre<name> script of a script that dev runs)',
    ),
  )
})

// Value: protects=a chat whose run the page itself blocks (an automatic load racing the click) never edits a project file, not temporarily and not after the learner says continue, and offers only choices that change no project file; fails_when=the skill or the README keeps the 1.0.59 wording that a Cursor agent read as allowing a temporary edit; why_new=Cycle 0066 task 35 (N66: Grok 4.6 High disabled the page's auto-load in src/pages/index.tsx after 「はい、続けて」); seam=skill and README text; no_claim=that a chat obeys it (the N66 Cursor retest)
test('the bundled skill and the README forbid temporary project edits, also after the learner agrees to continue', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const section = await readNextReadmeSection()
  // Act
  const paragraph =
    skill.split('\n\n').find((part) => part.startsWith('**Browser runs.**')) ??
    ''
  // Assert
  assert.ok(
    paragraph.includes(
      'not even temporarily or with a plan to restore them, and not after the learner agrees to continue',
    ),
  )
  assert.ok(
    paragraph.includes(
      'offer only choices that change no project file: another declared action or stop, another page, or explaining what the run did observe.',
    ),
  )
  assert.ok(
    section.includes(
      "never edits the project's files, config or scripts to make a run start or reach its stops, not even temporarily or after you agree to continue (when the page itself keeps the declared action from happening, such as an automatic load that races the click, it tells you what blocks it and offers only choices that change no project file)",
    ),
  )
})

// Protects from: a chat or a learner that finds a changed AGENTS.md after a run, takes it for Codebook's work or its own, and deletes it, only for the next start to write it again.
test('the help and the README say that Next itself writes the AGENTS.md of the app, and what stops it', async (context) => {
  // Arrange
  const help = await readRepositoryBrowserHelp(context)
  const readme = await readFile(join(__dirname, '../../README.md'), 'utf8')
  // Act
  const inHelp = help.nextQuickStart?.prerequisites[1] ?? ''
  const inReadme =
    readme
      .split('\n')
      .find((line) => line.startsWith('- Stop your own `next dev`')) ?? ''
  // Assert
  for (const phrase of [
    'A newer Next (16.5 does, 16.2 does not) also writes rules for coding agents into the AGENTS.md of the app folder each time its development server starts',
    'is made by Next, neither by Codebook nor by you',
    'agentRules: false with experimental.agentUpgrade: false in next.config stops it',
  ])
    assert.ok(inHelp.includes(phrase), phrase)
  for (const phrase of [
    "A newer Next (16.5 does, 16.2 does not) also writes rules for coding agents into the `AGENTS.md` of your app's folder each time its development server starts",
    "it is Next's, neither Codebook nor the chat made it",
    '`agentRules: false` with `experimental.agentUpgrade: false` in `next.config` stops it',
  ])
    assert.ok(inReadme.includes(phrase), phrase)
})
