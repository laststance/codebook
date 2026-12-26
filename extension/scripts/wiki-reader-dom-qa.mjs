import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFile,
  readFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { startDeepWikiReader } from '../dist/deepWikiReader.js'
import { modelScript } from '../skills/codebook/explainer-models.mjs'
import { explainerScript } from '../skills/codebook/explainer-patterns.mjs'
import {
  prepareWikiStage,
  publishWiki,
} from '../skills/codebook/publish-wiki.mjs'

import { readerDomCommandOptions } from './utils/readerDomCommandOptions.mjs'
import { readerDomFlowText } from './utils/readerDomFlowText.mjs'
import { readerDomSessionName } from './utils/readerDomSessionName.mjs'
import {
  DIAGRAMS_PAGE,
  FIGURES_PAGE,
  FIGURE_SOURCES,
  MODELS_PAGE,
} from './utils/wikiFigureSample.mjs'

/** What the check expects of its cases: `verify` that all pass, `red` that at least one fails (a new case shown failing before its fix). */
const mode = process.argv[2] ?? 'verify'
assert.match(mode, /^(?:red|verify)$/)
/** The folder that receives the report, the stills and the logs of the browser calls. */
const output = resolve(process.argv[3] ?? 'artifacts/wiki-reader-dom')
await mkdir(output, { recursive: true })
/** The browser CLI's session of this run: another check, and another run of this check into another folder, has another name ({@link readerDomSessionName}). */
const session = readerDomSessionName('wiki-reader', mode, output)

/** The first source the sample overview cites: a path long enough to wrap in the rail's entry, and the line the entry names. */
const OPEN_TARGET = {
  path: 'extension/src/runtimeSupport/utils/removeAbandonedProfiles.ts',
  line: 95,
}
/** How many entries the sample overview's outline has: more than the outline shows at once where the rail is a row. */
const OUTLINE_ENTRY_COUNT = 40
/** Why a start was refused in the owned clone's native check W-3: another window appeared to be updating. The page words it into its longest sentence of a refused update (about 341 characters with its lead words and its end). */
const REFUSAL_REASON =
  'An earlier chat or another editor window appears to be updating this Wiki (candidate wiki.stage-c34c9bc0-55bd-4a45-9bc0-eecfaa647e2b, written 11:04 AM GMT+9). Codebook waits for it until 11:19 AM GMT+9. If that chat was stopped, choose Update anyway in the editor’s notification.'
/** The pages a conflict names in the check, by hand-edited pages and by files of the learner's in the way alike: more than the sentence names, so the page offers the whole list. */
const CONFLICT_PATHS = Array.from(
  { length: 12 },
  (_unused, index) => `pages/reference/changed-by-hand-${index + 1}.html`,
)
/** A source whose path is about 200 characters long, and the line a page cites: the first source of the sample page {@link LONG_SOURCE_PAGE}, whose rail entry names it. */
const LONG_SOURCE = {
  path: 'packages/learning-replay-workspace/src/runtimeSupport/browserRunPreparation/configuredBrowserRunPreparationForReplay/internal/profiles/removeAbandonedBrowserProfilesAfterAnInterruptedRecordingSession.ts',
  line: 128,
}
const LONG_SOURCE_PAGE = 'pages/long-source.html'
/** The sample page that is printed into the shell of 0.2.29.0 after the publish: the overview's content under the stylesheet a site of that build carries, with the rail's entry as that build printed it. */
const PAGE_IN_THE_SHELL_OF_02290 = 'pages/shell-of-0.2.29.0.html'
/** A source whose path has no folder, and the line three sample pages cite first: the entry for which Chrome for Testing on C55 described the link as "package.json :31" (Cycle 0046 finding 600). */
const PACKAGE_MANIFEST = { path: 'package.json', line: 31 }
/** The three sample pages whose rail entry opens {@link PACKAGE_MANIFEST}: as this publisher prints it, printed into the shell of 0.2.29.0 after the publish (the entry its link alone), and put back after the publish into the entry of the builds of Cycle 0046 before finding 600 (the link described by the target shown beside it, with its wrap points). */
const PACKAGE_MANIFEST_PAGES = {
  asPublished: 'pages/package-manifest.html',
  inTheShellOf02290: 'pages/package-manifest-in-the-shell-of-0.2.29.0.html',
  describedByItsShownTarget:
    'pages/package-manifest-described-by-its-shown-target.html',
}
/** The chapter whose content is given script after the publish, as a Wiki published before the publisher refused event attributes and `javascript:` addresses carries it. */
const PAGE_WITH_CONTENT_SCRIPT = 'pages/chapter-1.html'
/** The content script of {@link PAGE_WITH_CONTENT_SCRIPT}: an image that fails to load with an event attribute, and a `javascript:` link; each one that runs notes itself in `window.contentScriptRuns`. */
const CONTENT_SCRIPT =
  '<p>Explained from source.</p><p><img src="missing-image.png" alt="A missing image" onerror="(window.contentScriptRuns = window.contentScriptRuns || []).push(\'onerror\')"></p><p><a id="content-script-link" href="javascript:void (window.contentScriptRuns = window.contentScriptRuns || []).push(\'link\')">Run</a></p>'
/** The chapter that is printed into the shell of 0.2.29.0 after the publish, as a site of that build carries it, and then gets a script written straight into its file, which no publisher prints. */
const PAGE_WITH_PLANTED_SCRIPT = 'pages/chapter-2.html'
/** The planted script of {@link PAGE_WITH_PLANTED_SCRIPT}, after the chapter's content; when it runs, it notes itself in `window.contentScriptRuns`. */
const PLANTED_SCRIPT =
  "<p>Explained from source.</p><script>(window.contentScriptRuns = window.contentScriptRuns || []).push('planted')</script>"
/** The chapter that gets links to a file and to another extension in the editor, a link of another editor's scheme and a refresh, written straight into its file after the publish, which no publisher prints since it refused them. */
const PAGE_WITH_FOREIGN_EDITOR_LINKS = 'pages/chapter-3.html'
/** The links of {@link PAGE_WITH_FOREIGN_EDITOR_LINKS}, after the chapter's content: a link to a file through VS Code, a link to another extension through Cursor, an image whose address is a file through VS Code, a link to a file through VS Code Insiders, and a refresh that moves the page to the first chapter after a second. */
const FOREIGN_EDITOR_LINKS =
  '<p>Explained from source.</p><p><a id="foreign-file-link" href="vscode://file/etc/hosts">The hosts file</a> <a id="foreign-extension-link" href="cursor://other.extension/run?task=1">Run the task</a> <img id="foreign-image" src="vscode://file/etc/a.png" alt="An image"> <a id="foreign-scheme-link" href="vscode-insiders://file/etc/hosts">The hosts file in Insiders</a></p><meta http-equiv="refresh" content="1;url=chapter-1.html">'
/** The chapter that gets, written straight into its file after the publish, what a browser acts on only once it reads a value as a browser does: a refresh written with a reference without its semicolon, a frame with a page of its own whose link opens a file in the editor, an svg link whose address an animation sets to such a file, and an image whose address a browser reads as a network path. */
const PAGE_WITH_ENCODED_REFUSALS = 'pages/chapter-6.html'
/** The markup of {@link PAGE_WITH_ENCODED_REFUSALS}, after the chapter's content. */
const ENCODED_REFUSALS =
  '<p>Explained from source.</p><meta http-equiv="&#114efresh" content="1;url=chapter-1.html"><p><iframe id="srcdoc-frame" title="A frame" srcdoc="&lt;a id=&quot;inner-link&quot; href=&quot;vscode://file/etc/hosts&quot;&gt;Inner&lt;/a&gt;"></iframe></p><svg width="120" height="24" role="img" aria-label="An animated link"><a id="animated-link" href="#none"><set attributeName="href" to="vscode://file/etc/hosts"/><text x="0" y="16">Animated</text></a></svg><p><img id="network-image" src="/&sol;attacker.invalid/x.png" alt="A network image"></p>'
/** The Wiki's own image, a PNG of one pixel published as an asset of the sample Wiki. */
const OWN_IMAGE = 'assets/own-image.png'
const OWN_IMAGE_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
/** The two chapters that get references to another host after the publish, with the Wiki's own image: one in this build's shell, whose page policy holds the fetch directives too, and one in the shell of 0.2.29.0, whose page policy does not, so only the reader's header stops its fetches. */
const PAGES_WITH_OTHER_HOST_REFERENCES = {
  thisShell: 'pages/chapter-4.html',
  shellOf02290: 'pages/chapter-2.html',
}
/** How long the check gives a page after its own image loaded before it asks the other host what was fetched from it. */
const OTHER_HOST_WAIT_MS = 1_000
/**
 * The references to another host a chapter gets, with the Wiki's own image: an image, an image by a protocol-relative address, a frame, a style sheet, a sound and a background.
 * @param {string} origin - The other host's origin, `http://127.0.0.1:<port>`.
 * @returns {string} The markup, put after the chapter's content.
 * @example
 * otherHostReferences('http://127.0.0.1:9') // => '<p><img id="own-image" src="../assets/own-image.png" …'
 */
const otherHostReferences = (origin) =>
  `<p><img id="own-image" src="../${OWN_IMAGE}" alt="The Wiki's own image"><img src="${origin}/image.png" alt="Another host's image"><img src="//${origin.slice('http://'.length)}/protocol-relative.png" alt="A protocol-relative image"></p><iframe title="Another host's frame" src="${origin}/frame.html"></iframe><link rel="stylesheet" href="${origin}/style.css"><audio src="${origin}/sound.mp3" preload="auto"></audio><p style="background:url(${origin}/background.png)">A background of another host</p>`
/** How long the check waits on {@link PAGE_WITH_FOREIGN_EDITOR_LINKS} before it reads the page: past the second after which its refresh would move the page. */
const REFRESH_WAIT_MS = 2_500
/** How long the check leaves the figures alone before it reads them again: nothing in them may start by itself. */
const FIGURE_REST_MS = 1_000
/** A script file written into the Wiki folder after the publish and named by its manifest, as no publisher writes it; when it runs, it notes itself in `window.contentScriptRuns`. */
const PLANTED_SCRIPT_FILE = 'assets/planted.js'
/** The text of {@link PLANTED_SCRIPT_FILE}. */
const PLANTED_SCRIPT_FILE_TEXT =
  "(window.contentScriptRuns = window.contentScriptRuns || []).push('planted file')"
/** The two chapters that point at {@link PLANTED_SCRIPT_FILE} after the publish: one with a script tag in its content, one with a script tag it leaves open before the reader's own, so that tag takes the reader's attributes. */
const PAGES_POINTING_AT_THE_PLANTED_FILE = {
  withScriptTag: 'pages/chapter-4.html',
  withScriptTagLeftOpen: 'pages/chapter-5.html',
}
/** The rail entry of a page after its link, as this publisher prints it and as the earlier builds printed it: what {@link withEntryAfterItsLink} replaces. */
const ENTRY_AFTER_ITS_LINK =
  / aria-describedby="codebook-open-target">Open in VS Code<\/a> .*?<\/p>/

/** The question the check asks in the composer, and what the reader answers it: twelve lines, so the conversation reaches its height limit and scrolls, and one cited line. */
const QUESTION = 'How is a page rendered?'
const ANSWER = {
  answer: Array.from(
    { length: 12 },
    (_unused, index) => `Step ${index + 1}: one part of the page is rendered.`,
  ).join('\n'),
  citations: [
    {
      mark: 'S1:1',
      path: 'src/a.ts',
      line: 1,
      sha256: '0f'.repeat(32),
      uri: 'vscode://laststance.codebook/source?root=%2Fsample&path=src%2Fa.ts&line=1&sha256=0f',
    },
  ],
  sourceChanged: false,
  readSources: [],
  notSeen: {
    names: [],
    withheldNames: [],
    changedPaths: [],
    droppedMarks: 0,
  },
}

/** A question whose words are markup and whose answer the check's reader holds back, so it runs until it is stopped. */
const HELD_QUESTION =
  'Does <img src=x onerror=alert(1)> or <script>alert(1)</script> run?'

/** A question the check's reader answers with every kind of block and with markup that a source file could have planted in the model's words. */
const MARKUP_QUESTION = 'What does the answer with markup hold?'
const MARKUP_ANSWER = {
  ...ANSWER,
  answer: [
    '## One **strong** heading',
    'A sentence with `code` and its line [[S1:1]].',
    '1. First\n2. Second\n   - inside',
    '> A quote',
    '| Name | Value |\n| --- | --- |\n| ROWS | 5 |',
    '```\n<b>code</b>\n```',
    '<script>window.answerScriptRuns = true</script>',
    '<img src="x" onerror="window.answerScriptRuns = true">',
    '[a link](javascript:window.answerScriptRuns=true) ![an image](https://other.example/a.png)',
  ].join('\n\n'),
}

/** The ids the reader gives its own elements in a served page: those of the shell's template, the description of the rail entry's link, the region of the update status, and the heading and the tooltip of the keyboard help. Two sample pages carry each of them on a heading of their article. */
const READER_IDS = [
  'theme-toggle',
  'article-title',
  'qa-form',
  'qa-input',
  'qa-response',
  'codebook-open-target',
  'codebook-update-status',
  'shortcut-title',
  'shortcut-tooltip',
]
/** The two sample pages whose headings carry the reader's ids: one as this publisher prints it, and one put back after the publish into the shape a publisher before this build printed, with the ids twice and the rail's entry as its link alone. */
const READER_IDS_PAGE = 'pages/reader-ids.html'
const READER_IDS_PAGE_PUBLISHED_BEFORE =
  'pages/reader-ids-published-before.html'

const runBrowserCli = promisify(execFile)

/**
 * Runs one call of the browser CLI and keeps what it printed beside the report, also when the call failed, so its log names the cause.
 * @param arguments_ - The CLI's command and its arguments, without the session.
 * @param label - The call's name; it is the name of its log file, and {@link readerDomCommandOptions} gives the call labelled `flow` the flow's own limit.
 * @returns What the call printed on its standard output.
 * @throws When the CLI could not be run, ended with an error or printed an error section.
 * @example
 * await command(['open', 'about:blank'], 'open')
 */
async function command(arguments_, label) {
  const printed = await runBrowserCli(
    'playwright-cli',
    [`-s=${session}`, ...arguments_],
    readerDomCommandOptions(label),
  ).catch((error) => ({
    // A CLI that could not be started printed nothing.
    stdout: error.stdout ?? '',
    stderr: `${error.stderr ?? ''}\n${String(error)}\n`,
    error,
  }))
  await writeFile(`${output}/${label}.log`, printed.stdout + printed.stderr)
  assert.equal(printed.error, undefined, String(printed.error))
  assert.equal(printed.stdout.includes('### Error'), false, printed.stdout)
  return printed.stdout
}

/**
 * Runs every release step of the check, also after one of them failed, so a browser that does not close cannot keep the reader or the temporary project alive.
 * @param steps - The steps, in the order they run; each releases one owned resource.
 * @returns Nothing.
 * @throws The first failure, after every step ran.
 * @example
 * await releaseEach([() => reader.close(), () => wiki.remove()])
 */
async function releaseEach(steps) {
  const failures = []
  for (const step of steps) await step().catch((error) => failures.push(error))
  assert.equal(failures.length, 0, String(failures[0]))
}

/**
 * Reads the flow's answer out of what the browser CLI printed for it: the JSON under the heading "### Result".
 * @param printed - The standard output of the call that ran the flow.
 * @returns The collected cases and page errors, as {@link runFlowKeepingCases} answered them.
 * @throws When the output holds no result section or the section is no JSON.
 * @example
 * flowReportOf('### Result\n{"cases":[],"errors":[]}\n### Ran code') // => { cases: [], errors: [] }
 */
function flowReportOf(printed) {
  const [, afterTheHeading = ''] = printed.split('### Result\n')
  const [resultSection] = afterTheHeading.split('\n###')
  return JSON.parse(resultSection)
}

/**
 * Fails the check unless its cases ended as its mode expects, naming the cases that failed.
 * @param checked - The report with the flow's cases and page errors.
 * @returns Nothing.
 * @throws When the page raised an error; in the mode `verify` when a case failed; in the mode `red` when every case passed.
 * @example
 * assertExpectedOutcome({ cases: [{ name: 'the rail fits', passed: true }], errors: [] }) // passes in the mode `verify`
 */
function assertExpectedOutcome(checked) {
  const failedCaseNames = checked.cases
    .filter((entry) => !entry.passed)
    .map((entry) => entry.name)
  assert.deepEqual(checked.errors, [], 'the page raised an error')
  // A red run shows a new case failing before its fix, so a run without a failure proves nothing.
  if (mode === 'red')
    assert.notDeepEqual(failedCaseNames, [], 'every case passed in a red run')
  else assert.deepEqual(failedCaseNames, [], 'cases failed')
}

/** Prints the report as the file `result.json` holds it. @example reportText({ mode: 'verify', cases: [] }) // => '{\n  "mode": "verify",\n  "cases": []\n}\n' */
const reportText = (checked) => `${JSON.stringify(checked, undefined, 2)}\n`

/**
 * Writes the manifest of the sample Wiki: an overview with a long outline whose first cited source is {@link OPEN_TARGET}, and enough further pages for a chapter list.
 * @param projectRoot - The sample project's real path.
 * @param sources - The indexed sources, each with its path and SHA-256.
 * @returns The manifest as the editor agent would write it into a prepared stage.
 * @example
 * sampleManifest('/tmp/x/sample', [{ path: 'src/a.ts', sha256: 'ab…' }]).pages[0].sources[0] // => { path: 'extension/src/…/removeAbandonedProfiles.ts', line: 95 }
 */
function sampleManifest(projectRoot, sources) {
  const outline = Array.from(
    { length: OUTLINE_ENTRY_COUNT },
    (_unused, index) => ({
      id: `part-${index + 1}`,
      // One entry cannot break, as an identifier in a heading cannot.
      label:
        index === 1
          ? 'createConfiguredBrowserRunPreparationForReplay'
          : `Part ${index + 1} of the rendering`,
    }),
  )
  const chapterTitles = [
    'Repository structure',
    'Architecture',
    'Authentication',
    'Creating an invoice',
    'Data layer',
    // A title that cannot break, as a page about one function has.
    'createConfiguredBrowserRunPreparationForReplay',
  ]
  const overviewContent = outline
    .map(
      (entry) =>
        // Each paragraph starts with a link, so a link stands at the article's left edge wherever the article is scrolled to.
        `<h2 id="${entry.id}">${entry.label}</h2><p><a href="#part-1">The first part</a> comes before how this part of a page is rendered.</p>`,
    )
    .join('')
  return {
    schemaVersion: 1,
    readerVersion: 2,
    repositoryRoot: projectRoot,
    generated: {
      revision: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
      at: '2026-10-05T12:00:00.000Z',
    },
    pages: [
      {
        path: 'index.html',
        title: 'Overview',
        section: 'Guide',
        contentHtml: overviewContent,
        sources: [OPEN_TARGET, { path: 'src/a.ts', line: 1 }],
        outline,
      },
      // The overview once more: this page is printed into the shell of 0.2.29.0 after the publish.
      {
        path: PAGE_IN_THE_SHELL_OF_02290,
        title: 'Overview',
        section: 'Guide',
        contentHtml: overviewContent,
        sources: [OPEN_TARGET, { path: 'src/a.ts', line: 1 }],
        outline,
      },
      // A page whose rail entry names a path of about 200 characters.
      {
        path: LONG_SOURCE_PAGE,
        title: 'A long source path',
        section: 'Guide',
        contentHtml:
          '<h2 id="where">Where it lives</h2><p>Explained from source.</p>',
        sources: [LONG_SOURCE],
        outline: [{ id: 'where', label: 'Where it lives' }],
      },
      // Three pages whose rail entry opens package.json line 31; two of them are put into the shape of an earlier build after the publish.
      ...Object.values(PACKAGE_MANIFEST_PAGES).map((path) => ({
        path,
        title: 'The package manifest',
        section: 'Guide',
        contentHtml:
          path === PACKAGE_MANIFEST_PAGES.asPublished
            ? `<h2 id="scripts">The package manifest</h2><p>Explained from <a href="vscode://laststance.codebook/source?root=${encodeURIComponent(projectRoot)}&amp;path=package.json&amp;line=31">package.json:31</a>.</p>`
            : '<h2 id="scripts">The package manifest</h2><p>Explained from source.</p>',
        sources: [PACKAGE_MANIFEST, { path: 'src/a.ts', line: 1 }],
        outline: [{ id: 'scripts', label: 'The package manifest' }],
      })),
      ...chapterTitles.map((title, index) => ({
        path: `pages/chapter-${index + 1}.html`,
        title,
        section: 'Guide',
        contentHtml: '<p>Explained from source.</p>',
        sources: [{ path: 'src/a.ts', line: 1 }],
        outline: [],
      })),
      // Each heading of these two pages carries an id of the reader, is named by the outline and is the target of a link of its page.
      ...[
        [READER_IDS_PAGE, 'Reader ids'],
        [READER_IDS_PAGE_PUBLISHED_BEFORE, 'Reader ids, published before'],
      ].map(([path, title]) => ({
        path,
        title,
        section: 'Guide',
        contentHtml: READER_IDS.map(
          (id) =>
            `<h2 id="${id}">Section ${id}</h2><p><a href="#${id}">The start of this section</a></p>`,
        ).join(''),
        sources: [{ path: 'src/a.ts', line: 1 }],
        outline: READER_IDS.map((id) => ({ id, label: `Section ${id}` })),
      })),
      // One figure of each Explainer Pattern drawn from source, one of each small model, and flows and a sequence of the diagram renderer.
      FIGURES_PAGE,
      MODELS_PAGE,
      DIAGRAMS_PAGE,
    ],
    assets: [OWN_IMAGE],
    excludedPaths: [],
    includedSources: sources,
  }
}

/**
 * Reads what the publisher printed into each field of the shell when it rendered a page, by matching the page against the shell it was rendered from; called by {@link pageInTheShellOf02290}.
 * @param page - A published page.
 * @param shell - The text of the shell that page was rendered from, with its `{{FIELD}}` marks.
 * @returns The value of every field of the shell, by its name.
 * @throws When the page is no page of that shell.
 * @example
 * fieldValuesOf('<title>Overview</title>', '<title>{{TITLE}}</title>') // => { TITLE: 'Overview' }
 */
function fieldValuesOf(page, shell) {
  const seenFields = new Set()
  const pattern = shell
    .split(/\{\{([A-Z_]+)\}\}/)
    .map((part, index) => {
      // Even parts are the shell's own text, odd parts the names of its fields.
      if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // A field the shell prints twice has the same value both times.
      if (seenFields.has(part)) return `\\k<${part}>`
      seenFields.add(part)
      return `(?<${part}>[\\s\\S]*?)`
    })
    .join('')
  const match = new RegExp(`^${pattern}$`).exec(page)
  assert.ok(match, 'the published page is not a page of the shipped shell')
  return match.groups
}

/**
 * Puts the rail entry of a published page into the shape an earlier build printed: everything from the link's description to the end of the entry is replaced; called after the publish for the sample pages of an earlier build.
 * @param page - The page, or its entry, as this publisher printed it.
 * @param entryEnd - What the earlier build printed from there on, starting with the end of the link's start tag.
 * @returns The page with that entry.
 * @throws When the page holds no entry as this publisher prints it, so a sample page cannot keep today's entry unseen.
 * @example
 * withEntryAfterItsLink(published, '>Open in VS Code</a></p>').includes('<a href="vscode://…">Open in VS Code</a></p>') // => true
 */
function withEntryAfterItsLink(page, entryEnd) {
  assert.match(page, ENTRY_AFTER_ITS_LINK)
  return page.replace(ENTRY_AFTER_ITS_LINK, entryEnd)
}

/**
 * Prints a page this publisher published into the shell of 0.2.29.0, as a site of that build carries it: the same content under that build's stylesheet and script, and the rail's entry as its link alone.
 *
 * The shell is the file `skills/codebook/reader-shell.html` of the tag v0.2.29.0 (`ae9c1f2`), kept beside this script because a CI checkout holds no tag; both shells have the same fields.
 *
 * @param page - The page as published today.
 * @param shell - The shell the page was rendered from.
 * @param shellOf02290 - The shell of 0.2.29.0.
 * @returns The page in the shell of 0.2.29.0.
 * @throws When the page is no page of `shell`, or the shell of 0.2.29.0 names a field today's shell has not.
 * @example
 * pageInTheShellOf02290(published, shell, shellOf02290).includes('<a href="vscode://…">Open in VS Code</a></p>') // => true
 */
function pageInTheShellOf02290(page, shell, shellOf02290) {
  const values = fieldValuesOf(page, shell)
  // 0.2.29.0 printed the entry as its link alone: no description and nothing beside the link.
  values.OPEN_SOURCE = withEntryAfterItsLink(
    values.OPEN_SOURCE,
    '>Open in VS Code</a></p>',
  )
  return shellOf02290.replace(/\{\{([A-Z_]+)\}\}/g, (field, name) => {
    assert.ok(Object.hasOwn(values, name), `no value for the field ${field}`)
    return values[name]
  })
}

/**
 * Publishes the sample Wiki with the shipped publisher into a new temporary project and changes one cited source afterwards, so the served page settles on the freshness label of a changed source.
 * @returns The project's root, the Wiki's folder and a `remove` that deletes the temporary folder.
 * @throws When a file cannot be written or the publisher refuses the candidate; the temporary folder is removed first.
 * @example
 * const wiki = await publishSampleWiki() // wiki.outputDirectory => '/tmp/codebook-wiki-reader-dom-x/sample/.codebook/wiki'
 */
async function publishSampleWiki() {
  const temporaryFolder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-reader-dom-')),
  )
  const remove = () => rm(temporaryFolder, { recursive: true, force: true })
  // The page's title names the project folder, so the folder has a fixed name.
  const projectRoot = join(temporaryFolder, 'sample')
  const outputDirectory = join(projectRoot, '.codebook', 'wiki')
  const sourceTexts = {
    [OPEN_TARGET.path]: Array.from(
      { length: 100 },
      (_unused, index) => `export const line${index + 1} = ${index + 1}`,
    ).join('\n'),
    [LONG_SOURCE.path]: Array.from(
      { length: 130 },
      (_unused, index) => `export const row${index + 1} = ${index + 1}`,
    ).join('\n'),
    [PACKAGE_MANIFEST.path]: Array.from(
      { length: 40 },
      (_unused, index) => `  "field${index + 1}": ${index + 1},`,
    ).join('\n'),
    'src/a.ts': 'export const value = 1\n',
    ...FIGURE_SOURCES,
  }
  try {
    const sources = []
    for (const [path, text] of Object.entries(sourceTexts)) {
      await mkdir(dirname(join(projectRoot, path)), { recursive: true })
      await writeFile(join(projectRoot, path), text)
      sources.push({
        path,
        sha256: createHash('sha256').update(text).digest('hex'),
      })
    }
    const { stage } = await prepareWikiStage({ projectRoot, outputDirectory })
    await writeFile(
      join(stage, 'codebook-wiki.json'),
      JSON.stringify(sampleManifest(projectRoot, sources)),
    )
    await mkdir(dirname(join(stage, OWN_IMAGE)), { recursive: true })
    await writeFile(join(stage, OWN_IMAGE), OWN_IMAGE_BYTES)
    await publishWiki({ projectRoot, outputDirectory, stageDirectory: stage })
    // One page goes back into the shape of a page published before this build: its headings carry the reader's ids themselves, and its rail entry is its link alone, as 0.2.29.0 printed it.
    const publishedBefore = join(
      outputDirectory,
      READER_IDS_PAGE_PUBLISHED_BEFORE,
    )
    await writeFile(
      publishedBefore,
      withEntryAfterItsLink(
        (await readFile(publishedBefore, 'utf8'))
          .replaceAll('"page-', '"')
          .replaceAll('#page-', '#'),
        '>Open in VS Code</a></p>',
      ),
    )
    // The overview and one page of the package manifest are printed into the shell of 0.2.29.0, so the rules the reader injects are laid out against the stylesheet a site of that build carries, and the entry it adds is read there.
    // Both shells are read with LF line endings, as the publisher reads its shell and a browser reads a page, also from a checkout that holds them with CRLF.
    const shell = (
      await readFile(
        new URL('../skills/codebook/reader-shell.html', import.meta.url),
        'utf8',
      )
    ).replace(/\r\n?/g, '\n')
    const shellOf02290 = (
      await readFile(
        new URL('./fixtures/reader-shell-0.2.29.0.txt', import.meta.url),
        'utf8',
      )
    ).replace(/\r\n?/g, '\n')
    for (const pagePath of [
      PAGE_IN_THE_SHELL_OF_02290,
      PACKAGE_MANIFEST_PAGES.inTheShellOf02290,
    ]) {
      const inTheShellOf02290 = join(outputDirectory, pagePath)
      await writeFile(
        inTheShellOf02290,
        pageInTheShellOf02290(
          await readFile(inTheShellOf02290, 'utf8'),
          shell,
          shellOf02290,
        ),
      )
    }
    // One chapter is printed into the shell of 0.2.29.0 and then gets a script written straight into its file.
    const withPlantedScript = join(outputDirectory, PAGE_WITH_PLANTED_SCRIPT)
    await writeFile(
      withPlantedScript,
      pageInTheShellOf02290(
        await readFile(withPlantedScript, 'utf8'),
        shell,
        shellOf02290,
      ).replace('<p>Explained from source.</p>', PLANTED_SCRIPT),
    )
    // One page of the package manifest gets the entry of the builds of Cycle 0046 before finding 600, as C55 printed it: the target shown beside the link, with its wrap point, is the link's description.
    const describedByItsShownTarget = join(
      outputDirectory,
      PACKAGE_MANIFEST_PAGES.describedByItsShownTarget,
    )
    await writeFile(
      describedByItsShownTarget,
      withEntryAfterItsLink(
        await readFile(describedByItsShownTarget, 'utf8'),
        ' aria-describedby="codebook-open-target">Open in VS Code</a> <span class="open-target" id="codebook-open-target">package.json<wbr>:31</span></p>',
      ),
    )
    // One chapter gets script in its content, as a Wiki published before the publisher refused it carries it.
    const withContentScript = join(outputDirectory, PAGE_WITH_CONTENT_SCRIPT)
    await writeFile(
      withContentScript,
      (await readFile(withContentScript, 'utf8')).replace(
        '<p>Explained from source.</p>',
        CONTENT_SCRIPT,
      ),
    )
    // A script file is written into the Wiki folder and named by its manifest, and two chapters point at it: one with a script tag, one with a script tag it leaves open before the reader's own.
    await mkdir(join(outputDirectory, 'assets'), { recursive: true })
    await writeFile(
      join(outputDirectory, PLANTED_SCRIPT_FILE),
      PLANTED_SCRIPT_FILE_TEXT,
    )
    const publishedManifest = join(outputDirectory, 'codebook-wiki.json')
    const manifest = JSON.parse(await readFile(publishedManifest, 'utf8'))
    await writeFile(
      publishedManifest,
      JSON.stringify({
        ...manifest,
        assets: [...manifest.assets, PLANTED_SCRIPT_FILE],
      }),
    )
    const withScriptTag = join(
      outputDirectory,
      PAGES_POINTING_AT_THE_PLANTED_FILE.withScriptTag,
    )
    await writeFile(
      withScriptTag,
      (await readFile(withScriptTag, 'utf8')).replace(
        '<p>Explained from source.</p>',
        `<p>Explained from source.</p><script src="../${PLANTED_SCRIPT_FILE}"></script>`,
      ),
    )
    const withScriptTagLeftOpen = join(
      outputDirectory,
      PAGES_POINTING_AT_THE_PLANTED_FILE.withScriptTagLeftOpen,
    )
    await writeFile(
      withScriptTagLeftOpen,
      (await readFile(withScriptTagLeftOpen, 'utf8')).replace(
        '</body>',
        `<script src="../${PLANTED_SCRIPT_FILE}" </body>`,
      ),
    )
    // One chapter gets links to a file and to another extension in the editor, written straight into its file.
    const withForeignEditorLinks = join(
      outputDirectory,
      PAGE_WITH_FOREIGN_EDITOR_LINKS,
    )
    await writeFile(
      withForeignEditorLinks,
      (await readFile(withForeignEditorLinks, 'utf8')).replace(
        '<p>Explained from source.</p>',
        FOREIGN_EDITOR_LINKS,
      ),
    )
    // One chapter gets what a browser acts on only once it reads a value's references, written straight into its file.
    const withEncodedRefusals = join(
      outputDirectory,
      PAGE_WITH_ENCODED_REFUSALS,
    )
    await writeFile(
      withEncodedRefusals,
      (await readFile(withEncodedRefusals, 'utf8')).replace(
        '<p>Explained from source.</p>',
        ENCODED_REFUSALS,
      ),
    )
    await appendFile(
      join(projectRoot, 'src/a.ts'),
      '// changed after the publish\n',
    )
  } catch (error) {
    await remove()
    throw error
  }
  return { projectRoot, outputDirectory, remove }
}

/**
 * Publishes a one-page Wiki with a copy of the shipped publisher whose reader shell has CRLF line endings, as a Windows checkout with `core.autocrlf=true` writes it and a VSIX packaged from such a checkout carries it: the publisher, the page renderer and the diagram renderer are copied as they are, the shell with every line ending as CRLF.
 * @returns {Promise<{ projectRoot: string, outputDirectory: string, remove: () => Promise<void> }>} The project's root, the Wiki's folder and a `remove` that deletes the temporary folder.
 * @throws When a file cannot be copied or written, or the publisher refuses the candidate; the temporary folder is removed first.
 * @example
 * const crlf = await publishWikiFromCrlfShell() // crlf.outputDirectory => '/tmp/codebook-wiki-crlf-shell-x/crlf/.codebook/wiki'
 */
async function publishWikiFromCrlfShell() {
  const temporaryFolder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-crlf-shell-')),
  )
  const remove = () => rm(temporaryFolder, { recursive: true, force: true })
  const skill = join(temporaryFolder, 'skill')
  const projectRoot = join(temporaryFolder, 'crlf')
  const outputDirectory = join(projectRoot, '.codebook', 'wiki')
  const source = 'export const value = 1\n'
  try {
    await mkdir(skill)
    for (const name of [
      'publish-wiki.mjs',
      'render-wiki.mjs',
      'render-wiki-diagrams.mjs',
      'explainer-patterns.mjs',
      'explainer-models.mjs',
      'reader-shell.html',
    ]) {
      const text = await readFile(
        new URL(`../skills/codebook/${name}`, import.meta.url),
        'utf8',
      )
      await writeFile(
        join(skill, name),
        name === 'reader-shell.html' ? text.replace(/\r?\n/g, '\r\n') : text,
      )
    }
    const publisher = await import(
      pathToFileURL(join(skill, 'publish-wiki.mjs')).href
    )
    await mkdir(join(projectRoot, 'src'), { recursive: true })
    await writeFile(join(projectRoot, 'src/a.ts'), source)
    const { stage } = await publisher.prepareWikiStage({
      projectRoot,
      outputDirectory,
    })
    await writeFile(
      join(stage, 'codebook-wiki.json'),
      JSON.stringify({
        schemaVersion: 1,
        readerVersion: 2,
        repositoryRoot: projectRoot,
        generated: {
          revision: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
          at: '2026-10-05T12:00:00.000Z',
        },
        pages: [
          {
            path: 'index.html',
            title: 'Overview',
            section: 'Guide',
            contentHtml:
              '<h2 id="start">Start</h2><p>Explained from source.</p>',
            sources: [{ path: 'src/a.ts', line: 1 }],
            outline: [{ id: 'start', label: 'Start' }],
          },
        ],
        assets: [],
        excludedPaths: [],
        includedSources: [
          {
            path: 'src/a.ts',
            sha256: createHash('sha256').update(source).digest('hex'),
          },
        ],
      }),
    )
    await publisher.publishWiki({
      projectRoot,
      outputDirectory,
      stageDirectory: stage,
    })
  } catch (error) {
    await remove()
    throw error
  }
  return { projectRoot, outputDirectory, remove }
}

/** Lays out pages of a served Wiki in real Chrome and measures the right rail, the chapter list, the reading column with its composer and the missing-page line, and reads the rail entry's link in Chrome's accessibility tree. It adds its cases and the page's errors to the lists of `collected`, which {@link runFlowKeepingCases} answers also when a step throws. It runs in the browser CLI as text, so it uses only its arguments and what it defines itself. @example await check(page, options, { cases: [], errors: [] }) */
async function check(page, options, collected) {
  const { cases } = collected
  const { errors } = collected
  page.on('pageerror', (error) => errors.push(String(error)))
  page.setDefaultTimeout(5_000)
  /** The page of the sample Wiki the steps of a page open, and what the name of a case says of it: the overview as this publisher printed it, then the same content in the shell of 0.2.29.0. The stills of the second page go into a folder of their own. */
  let wikiPage = 'index.html'
  let caseSuffix = ''
  const outputOfTheOverview = options.output
  /** Adds one case; it passed when every named check of it holds. @example record('the rail fits', { height: 216 }, { isShort: true }) */
  const record = (name, actual, checks) =>
    cases.push({
      name: `${name}${caseSuffix}`,
      actual: { ...actual, checks },
      passed: Object.values(checks).every(Boolean),
    })
  /** Makes the check's reader answer one update state from now on: `idle`, `refused` (a start refused because another window appears to be updating), `conflict` (twelve pages changed by hand), `watchPastItsBound` (a VS Code watch that passed its 15 minutes) or `learnerFiles` (a VS Code update that stopped on twelve files of the learner's); the next page that is opened shows it as a learner's page does. @example await answerUpdateStatus('refused') */
  const answerUpdateStatus = (name) =>
    page.request.get(`${options.updateStatusControl}${name}`)
  /** Opens a page of the served Wiki at one viewport and waits until its script has written the freshness of the changed source; the page of the running pass unless one is named. @example await openWiki(960, 600) */
  const openWiki = async (width, height, pagePath = wikiPage) => {
    await page.setViewportSize({ width, height })
    await page.goto(`${options.url}${pagePath}`)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-codebook-freshness]').textContent ===
        'Source changed · Update available',
    )
  }
  /** Scrolls the part that scrolls around a control until half of the control is out of sight at one of its edges, as after the learner scrolled past it. Half and not all of it: the browser brings a control that is partly in sight back to the nearest edge, and one that is out of sight to the middle. @returns How many pixels of the control's height are out of sight then; fewer than half where the scroller's range ends first. @example await scrollHalfOutOfSight('.output a', 'bottom') // => 7.2 */
  const scrollHalfOutOfSight = (selector, edge) =>
    page.evaluate(
      ([shown, side]) => {
        const element = document.querySelector(shown)
        let scroller = element.parentElement
        while (getComputedStyle(scroller).overflowX === 'visible')
          scroller = scroller.parentElement
        const clipTop =
          scroller.getBoundingClientRect().top + scroller.clientTop
        const clipBottom = clipTop + scroller.clientHeight
        const before = element.getBoundingClientRect()
        const middle = (before.top + before.bottom) / 2
        scroller.scrollTop +=
          middle - (side === 'bottom' ? clipBottom : clipTop)
        const box = element.getBoundingClientRect()
        return (
          Math.round(
            Math.max(box.bottom - clipBottom, clipTop - box.top, 0) * 10,
          ) / 10
        )
      },
      [selector, edge],
    )
  /** Gives one element the keyboard focus the way the Tab key does, so `:focus-visible` holds for it: the script focuses it, Shift+Tab leaves it and Tab comes back. With an edge the element is scrolled half out of sight at that edge before the Tab key comes back to it, so the browser scrolls it back as it does for a learner. @returns How many pixels of the element were out of sight before the Tab key reached it; null without an edge. @example await focusWithKeyboard('.open-in-editor a') // => null */
  const focusWithKeyboard = async (selector, edge) => {
    await page.evaluate(
      (focused) => document.querySelector(focused).focus(),
      selector,
    )
    await page.keyboard.press('Shift+Tab')
    const outOfSightPx = edge
      ? await scrollHalfOutOfSight(selector, edge)
      : null
    await page.keyboard.press('Tab')
    return outOfSightPx
  }
  /** Reads where the focus ring of an element lies against the box its nearest scrolling ancestor clips at, on all four sides. The ring reaches the outline's offset plus its width outside the element; a reach of zero is a ring inside it. @example await focusRing('.outline a') // => { isFocusedByKeyboard: true, reachPx: 0, leftInsideClipPx: 0, rightInsideClipPx: 12, topInsideClipPx: 40, bottomInsideClipPx: 300, … } */
  const focusRing = (selector) =>
    page.evaluate((focused) => {
      const scrollerOf = (start) => {
        let scroller = start.parentElement
        while (
          scroller !== document.documentElement &&
          getComputedStyle(scroller).overflowX === 'visible'
        )
          scroller = scroller.parentElement
        return scroller
      }
      const tenths = (pixels) => Math.round(pixels * 10) / 10
      const element = document.querySelector(focused)
      const style = getComputedStyle(element)
      const reachPx =
        Number.parseFloat(style.outlineOffset) +
        Number.parseFloat(style.outlineWidth)
      const scroller = scrollerOf(element)
      const box = element.getBoundingClientRect()
      const scrollerBox = scroller.getBoundingClientRect()
      const scrollerStyle = getComputedStyle(scroller)
      const borderOf = (side) =>
        Number.parseFloat(scrollerStyle[`border${side}Width`])
      // The scroller clips at its padding box, less a scrollbar that takes room. The rounded layout sizes differ by whole pixels, so their difference is the bar exactly, and the edges keep their fractions.
      const barAtTheRight =
        scroller.offsetWidth -
        scroller.clientWidth -
        borderOf('Left') -
        borderOf('Right')
      const barAtTheBottom =
        scroller.offsetHeight -
        scroller.clientHeight -
        borderOf('Top') -
        borderOf('Bottom')
      return {
        isFocusedByKeyboard:
          document.activeElement === element &&
          element.matches(':focus-visible'),
        outlineOffset: style.outlineOffset,
        outlineWidth: style.outlineWidth,
        outlineStyle: style.outlineStyle,
        outlineColor: style.outlineColor,
        scroller: scroller.className || scroller.tagName,
        reachPx,
        leftInsideClipPx: tenths(
          box.left - reachPx - (scrollerBox.left + borderOf('Left')),
        ),
        rightInsideClipPx: tenths(
          scrollerBox.right -
            borderOf('Right') -
            barAtTheRight -
            (box.right + reachPx),
        ),
        topInsideClipPx: tenths(
          box.top - reachPx - (scrollerBox.top + borderOf('Top')),
        ),
        bottomInsideClipPx: tenths(
          scrollerBox.bottom -
            borderOf('Bottom') -
            barAtTheBottom -
            (box.bottom + reachPx),
        ),
      }
    }, selector)
  /** Reads the open control of the right rail and the row around it: the text the entry shows, its link and the text of what describes the link, the lines and widths of its label, its shown target and the line number that ends the target, and the widths of the update panel, the outline and the output block. @example (await measureEntry()).labelLines // => 1 */
  const measureEntry = () =>
    page.evaluate(() => {
      const textOf = (node) => {
        const text = document.createRange()
        text.selectNodeContents(node)
        return text
      }
      // A range answers one box or more per line of its text, and the boxes of one line share their top.
      const lineCount = (text) =>
        new Set([...text.getClientRects()].map((box) => Math.round(box.top)))
          .size
      const tenths = (pixels) => Math.round(pixels * 10) / 10
      const widthOf = (boxed) => tenths(boxed.getBoundingClientRect().width)
      const entry = document.querySelector('.open-in-editor')
      const link = entry.querySelector('a')
      const target = entry.querySelector('.open-target')
      // The colon and the line number end the target's last piece of text.
      const lastPiece = target.lastChild
      const lineNumber = document.createRange()
      lineNumber.setStart(lastPiece, lastPiece.data.lastIndexOf(':'))
      lineNumber.setEnd(lastPiece, lastPiece.data.length)
      const rail = document.querySelector('.right-rail')
      const output = rail.querySelector('.output')
      const chapters = document.querySelector('.chapters')
      return {
        railDisplay: getComputedStyle(rail).display,
        // The copy of the file and line that only describes the link is no text the entry shows.
        entryText: [...entry.childNodes]
          .filter(
            (node) =>
              !(node instanceof Element && node.classList.contains('sr-only')),
          )
          .map((node) => node.textContent)
          .join(''),
        linkText: link.textContent,
        linkDescription:
          document.getElementById(link.getAttribute('aria-describedby'))
            ?.textContent ?? null,
        labelLines: lineCount(textOf(link)),
        labelLineWidth: widthOf(textOf(link)),
        targetLines: lineCount(textOf(target)),
        targetWidth: widthOf(target),
        lineNumberText: lineNumber.toString(),
        lineNumberLines: lineCount(lineNumber),
        controlWidth: widthOf(entry),
        outlineWidth: widthOf(rail.querySelector('nav')),
        panelWidth: widthOf(
          document.querySelector('[data-codebook-update-group]'),
        ),
        outputWidth: widthOf(output),
        outputLabelLines: lineCount(textOf(output.querySelector('p'))),
        changeLocationLines: lineCount(textOf(output.querySelector('a'))),
        outputRightBeyondRailPx: tenths(
          output.getBoundingClientRect().right -
            rail.getBoundingClientRect().right,
        ),
        railClientWidth: rail.clientWidth,
        railScrollWidth: rail.scrollWidth,
        chaptersClientWidth: chapters.clientWidth,
        chaptersScrollWidth: chapters.scrollWidth,
        pageClientWidth: document.documentElement.clientWidth,
        pageScrollWidth: document.documentElement.scrollWidth,
      }
    })
  /** Reads the rail's parts against the rail's own box, and what the update panel says: its state, its sentence, its output line and the summary of its detail; the detail's sizes are null while the panel has none. @example (await measureRail()).rail.height // => 200.1 */
  const measureRail = () =>
    page.evaluate(() => {
      const heightOf = (element) =>
        Math.round(element.getBoundingClientRect().height * 10) / 10
      const sizesOf = (element) => ({
        height: heightOf(element),
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
      })
      const rail = document.querySelector('.right-rail')
      const panel = document.querySelector('[data-codebook-update-group]')
      const detail = document.querySelector('[data-codebook-update-detail]')
      const textOf = (element) => (element ? element.textContent : null)
      const status = document.querySelector('[data-codebook-update-status]')
      return {
        railDisplay: getComputedStyle(rail).display,
        statusState: status.getAttribute('data-state'),
        statusText: status.textContent,
        outputLine: textOf(
          document.querySelector('[data-codebook-update-output]'),
        ),
        detailSummary: textOf(detail && detail.querySelector('summary')),
        isDetailOpen: detail !== null && detail.open,
        rail: sizesOf(rail),
        panel: sizesOf(panel),
        panelWidth: Math.round(panel.getBoundingClientRect().width * 10) / 10,
        panelBottomBelowRailBottom:
          Math.round(
            (panel.getBoundingClientRect().bottom -
              rail.getBoundingClientRect().bottom) *
              10,
          ) / 10,
        status: sizesOf(
          document.querySelector('[data-codebook-update-status]'),
        ),
        outline: sizesOf(rail.querySelector('nav')),
        detail: detail
          ? sizesOf(detail)
          : { height: null, clientHeight: null, scrollHeight: null },
        readingColumnHeight: heightOf(
          document.querySelector('.reading-column'),
        ),
        viewportHeight: window.innerHeight,
      }
    })
  /** The checks both states of the update panel share at 960 x 600: the rail cuts nothing, the outline scrolls inside 160 px, the article keeps its room. @example railChecks(await measureRail()).isSentenceWhole // => true */
  const railChecks = (measured) => ({
    isRow: measured.railDisplay === 'flex',
    hasRailNoScroll: measured.rail.scrollHeight <= measured.rail.clientHeight,
    isPanelInsideRail: measured.panelBottomBelowRailBottom <= 0,
    hasPanelNoScroll:
      measured.panel.scrollHeight <= measured.panel.clientHeight,
    isSentenceWhole:
      measured.status.scrollHeight <= measured.status.clientHeight,
    isOutlineAtMost160: measured.outline.height <= 160,
    doesOutlineScrollInside:
      measured.outline.scrollHeight > measured.outline.clientHeight,
    doesReadingColumnKeepRoom: measured.readingColumnHeight >= 200,
  })

  /** Reads where the parts of the reading column stand, with the article, the composer and the conversation scrolled to their starts and no control focused, so two readings compare. The composer's content box is its box inside its border and its padding. @example (await readingColumnBoxes()).questionField // => [271.2, 601.39, 566.05, 40] */
  const readingColumnBoxes = () =>
    page.evaluate(() => {
      document.activeElement.blur()
      for (const scrolled of ['.wiki-article', '.composer', '.wiki-turns'])
        document.querySelector(scrolled).scrollTop = 0
      const hundredths = (pixels) => Math.round(pixels * 100) / 100
      const boxOf = (selector) => {
        const box = document.querySelector(selector).getBoundingClientRect()
        return [box.left, box.top, box.width, box.height].map(hundredths)
      }
      const article = document.querySelector('.wiki-article')
      const composer = document.querySelector('.composer')
      const turns = document.querySelector('.wiki-turns')
      const composerBox = composer.getBoundingClientRect()
      const style = getComputedStyle(composer)
      const padding = ['Left', 'Top', 'Right', 'Bottom'].map((side) =>
        Number.parseFloat(style[`padding${side}`]),
      )
      return {
        articlePaddingLeft: getComputedStyle(article).paddingLeft,
        composerPaddingLeft: style.paddingLeft,
        isConversationScrolling: turns.scrollHeight > turns.clientHeight,
        doesComposerLeaveTheArticleItsShare:
          // The room for the focus rings below the composer lies outside the column.
          composerBox.height - Number.parseFloat(style.paddingBottom) <=
          document.querySelector('.reading-column').clientHeight * 0.6 + 0.5,
        boxes: {
          title: boxOf('.wiki-article h1'),
          sourceFiles: boxOf('.source-files'),
          firstParagraph: boxOf('.wiki-article p'),
          questionField: boxOf('#qa-input'),
          askCodebook: boxOf('#qa-form button[type=submit]'),
          conversation: boxOf('.wiki-turns'),
          connection: boxOf('.connection'),
          composerContent: [
            composerBox.left + composer.clientLeft + padding[0],
            composerBox.top + composer.clientTop + padding[1],
            composer.clientWidth - padding[0] - padding[2],
            composer.clientHeight - padding[1] - padding[3],
          ].map(hundredths),
        },
      }
    })
  /** Counts the pixels in which two stills of the same size differ by more than the rounding of an anti-aliased corner (8 of 255 levels in one colour channel; the faintest line of the page, its border colour on its background, differs by 32). The page decodes the stills, so the check needs no image library. @example await pictureDifference(first, second) // => { width: 692, height: 86, otherWidth: 692, otherHeight: 86, differentPixels: 0, largestDifference: 2, isDrawnTheSame: true } */
  const pictureDifference = (first, second) =>
    page.evaluate(
      async (pictures) => {
        const pixelsOf = async (base64) => {
          const bytes = Uint8Array.from(atob(base64), (character) =>
            character.charCodeAt(0),
          )
          const bitmap = await createImageBitmap(
            new Blob([bytes], { type: 'image/png' }),
          )
          const context = new OffscreenCanvas(
            bitmap.width,
            bitmap.height,
          ).getContext('2d')
          context.drawImage(bitmap, 0, 0)
          return context.getImageData(0, 0, bitmap.width, bitmap.height)
        }
        const [one, other] = [
          await pixelsOf(pictures[0]),
          await pixelsOf(pictures[1]),
        ]
        let differentPixels = 0
        let largestDifference = 0
        for (let index = 0; index < one.data.length; index += 4) {
          const difference = Math.max(
            Math.abs(one.data[index] - other.data[index]),
            Math.abs(one.data[index + 1] - other.data[index + 1]),
            Math.abs(one.data[index + 2] - other.data[index + 2]),
          )
          largestDifference = Math.max(largestDifference, difference)
          if (difference > 8) differentPixels += 1
        }
        return {
          width: one.width,
          height: one.height,
          otherWidth: other.width,
          otherHeight: other.height,
          differentPixels,
          largestDifference,
          // Stills of two sizes share no pixel grid, so only stills of one size can be drawn the same.
          isDrawnTheSame:
            one.data.length === other.data.length && differentPixels === 0,
        }
      },
      [first.toString('base64'), second.toString('base64')],
    )
  /** Reads the reading column twice, as served and with a style that takes the room for the focus rings back (the paddings, margins, top border and height limit the article and the composer had before they kept that room), and takes two stills each time: the composer with its top border and 12 px around it, and the article from its content edge. The strip of room at the article's left is not in its still: ink the article cut at its edge before (the fringe of a glyph) may show there now. @example (await withAndWithoutRoom('wiki-reading-1200')).composerPicture.differentPixels // => 0 */
  const withAndWithoutRoom = async (still) => {
    const asServed = await readingColumnBoxes()
    const clips = await page.evaluate(() => {
      const boxOf = (selector) =>
        document.querySelector(selector).getBoundingClientRect()
      const column = boxOf('.reading-column')
      const contentLeft = Math.ceil(boxOf('.wiki-article h1').left)
      const composerTop = Math.floor(boxOf('.composer').top) - 2
      return {
        article: {
          x: contentLeft,
          y: Math.floor(column.top),
          width: Math.ceil(column.right) + 12 - contentLeft,
          height: composerTop - Math.floor(column.top),
        },
        composer: {
          x: Math.floor(column.left) - 12,
          y: composerTop,
          width: Math.ceil(column.width) + 24,
          height: Math.ceil(column.bottom) + 12 - composerTop,
        },
      }
    })
    /** Takes a still of one region again, a frame apart, until two in a row are the same picture: a loaded machine can show a region before its final raster (an anti-aliased corner one shade off), which is no difference of the layout (F135). Gives up after 10 stills and keeps the last. @example (await settledStill(clips.composer, 'wiki-reading-720-composer')).retakes // => 0 */
    const settledStill = async (clip, name) => {
      let picture = await page.screenshot({
        clip,
        path: `${options.output}/${name}.png`,
      })
      for (let retakes = 0; retakes < 10; retakes += 1) {
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        )
        const again = await page.screenshot({
          clip,
          path: `${options.output}/${name}.png`,
        })
        // Two stills in a row that are the same picture are the settled one.
        if (again.toString('base64') === picture.toString('base64'))
          return { picture: again, retakes }
        picture = again
      }
      return { picture, retakes: 10 }
    }
    const picturesOf = async (suffix) => {
      const article = await settledStill(
        clips.article,
        `${still}-article${suffix}`,
      )
      const composer = await settledStill(
        clips.composer,
        `${still}-composer${suffix}`,
      )
      return {
        article: article.picture,
        composer: composer.picture,
        retakes: { article: article.retakes, composer: composer.retakes },
      }
    }
    const picturesAsServed = await picturesOf('')
    await page.evaluate(() => {
      const style = document.createElement('style')
      style.setAttribute('data-check-room-taken-back', '')
      style.textContent =
        '.wiki-article{padding-left:0;margin-left:0}.composer{border-image:none;padding:.6rem 0 0;margin:0;max-height:34%}.composer[data-codebook-has-turns]{max-height:60%}'
      document.head.append(style)
    })
    const withoutRoom = await readingColumnBoxes()
    const picturesWithoutRoom = await picturesOf('-without-room')
    await page.evaluate(() =>
      document.querySelector('[data-check-room-taken-back]').remove(),
    )
    return {
      asServed,
      withoutRoom,
      // How many stills each region took to settle, as served and without the room (F135).
      stillRetakes: {
        asServed: picturesAsServed.retakes,
        withoutRoom: picturesWithoutRoom.retakes,
      },
      articlePicture: await pictureDifference(
        picturesAsServed.article,
        picturesWithoutRoom.article,
      ),
      composerPicture: await pictureDifference(
        picturesAsServed.composer,
        picturesWithoutRoom.composer,
      ),
    }
  }
  /** Focuses each named control with the keyboard and reads its ring against the part that scrolls around it. A control named with an edge is first scrolled half out of sight at that edge. @example (await ringsOf([['questionField', '#qa-input']], 'wiki-reading-focus-1200')).questionField.leftInsideClipPx // => 0 */
  const ringsOf = async (controls, still) => {
    const rings = {}
    for (const [name, selector, edge] of controls) {
      const outOfSightPx = await focusWithKeyboard(selector, edge)
      rings[name] = { ...(await focusRing(selector)), outOfSightPx }
      await page.screenshot({
        path: `${options.output}/${still}-${name}.png`,
      })
    }
    return rings
  }
  /** Deletes the conversation that an earlier step asked, as **Clear conversation** does; the page that is open is loaded before it is used, so it shows none. */
  const clearConversation = async () => {
    await page.evaluate(async () => {
      const prefix = location.pathname.split('/').slice(0, 3).join('/')
      await fetch(`${prefix}/api/clear`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    })
    await page.reload()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-codebook-freshness]').textContent ===
        'Source changed · Update available',
    )
  }
  /** Measures the reading column of the page that is open: the room for the focus rings against a reading without it, at rest and with an answer, and the ring of every control a learner reaches there with the Tab key. The question is typed and asked as a learner asks it, and the reader answers it. @example (await measureReadingColumn('1200')).rings.questionField.leftInsideClipPx // => 0 */
  const measureReadingColumn = async (width) => {
    await clearConversation()
    const atRest = await withAndWithoutRoom(`wiki-reading-${width}`)
    const ringsAtRest = await ringsOf(
      [
        ['sourceFiles', '.source-files > summary'],
        ['articleLink', '.wiki-article p a'],
        ['articleLinkScrolledToTheBottom', '#part-9 + p a', 'bottom'],
        ['questionField', '#qa-input'],
        ['askCodebook', '#qa-form button[type=submit]'],
        ['connection', '.connection > summary'],
      ],
      `wiki-reading-focus-${width}`,
    )
    await page.fill('#qa-input', options.question)
    await page.click('#qa-form button[type=submit]')
    await page.waitForSelector('.wiki-sources a')
    await page.mouse.move(0, 0)
    const ringsWithAnAnswer = await ringsOf(
      [
        ['foldConversation', '.wiki-conversation-fold'],
        ['clearConversation', '.wiki-conversation-clear'],
        ['conversation', '.wiki-turns'],
        ['answerCitation', '.wiki-sources a'],
        ['answerCitationScrolledToTheBottom', '.wiki-sources a', 'bottom'],
        ['askCodebookWithAnAnswer', '#qa-form button[type=submit]'],
        ['connectionWithAnAnswer', '.connection > summary'],
      ],
      `wiki-reading-focus-${width}`,
    )
    const withAnAnswer = await withAndWithoutRoom(
      `wiki-reading-answer-${width}`,
    )
    return {
      room: { atRest, withAnAnswer },
      rings: { ...ringsAtRest, ...ringsWithAnAnswer },
    }
  }
  /** The checks of the room for the focus rings: it is there, and every part stands, and at rest is drawn, as without it. A scrollbar of the composer stands 5 px further right with the room, so with an answer the boxes are compared and not the stills. @example roomChecks(measured.room).isComposerDrawnTheSameAtRest // => true */
  const roomChecks = ({ atRest, withAnAnswer }) => ({
    doesArticleKeepRoom: atRest.asServed.articlePaddingLeft === '5px',
    doesComposerKeepRoom: atRest.asServed.composerPaddingLeft === '5px',
    isArticleRoomTakenBackForTheComparison:
      atRest.withoutRoom.articlePaddingLeft === '0px',
    isComposerRoomTakenBackForTheComparison:
      atRest.withoutRoom.composerPaddingLeft === '0px',
    doesEveryPartStandTheSameAtRest:
      JSON.stringify(atRest.asServed.boxes) ===
      JSON.stringify(atRest.withoutRoom.boxes),
    isArticleDrawnTheSameAtRest: atRest.articlePicture.isDrawnTheSame,
    isComposerDrawnTheSameAtRest: atRest.composerPicture.isDrawnTheSame,
    doesTheAnswerMakeTheConversationScroll:
      withAnAnswer.asServed.isConversationScrolling,
    doesTheConversationLeaveTheArticleItsShare:
      withAnAnswer.asServed.doesComposerLeaveTheArticleItsShare,
    doesEveryPartStandTheSameWithAnAnswer:
      JSON.stringify(withAnAnswer.asServed.boxes) ===
      JSON.stringify(withAnAnswer.withoutRoom.boxes),
  })
  /** The checks of a set of focus rings: each control has the keyboard focus and no side of its ring lies outside the part that scrolls around it. @example ringChecks({ questionField: ring }).questionFieldRingLeftIsInside // => true */
  const ringChecks = (rings) =>
    Object.fromEntries(
      Object.entries(rings).flatMap(([name, ring]) => [
        [`${name}IsFocusedByKeyboard`, ring.isFocusedByKeyboard],
        [`${name}RingLeftIsInside`, ring.leftInsideClipPx >= 0],
        [`${name}RingRightIsInside`, ring.rightInsideClipPx >= 0],
        [`${name}RingTopIsInside`, ring.topInsideClipPx >= 0],
        [`${name}RingBottomIsInside`, ring.bottomInsideClipPx >= 0],
        // A control that was to be scrolled half out of sight was partly out of sight before the keyboard reached it.
        ...(ring.outOfSightPx === null
          ? []
          : [[`${name}WasPartlyOutOfSight`, ring.outOfSightPx > 0]]),
      ]),
    )

  const measureEntryInRow = async () => {
    // Arrange: the overview at 720 px, where the right rail is a row (701 to 1000 px) and the entry's target is a long path.
    await openWiki(720, 720)
    // Act
    const entry = await measureEntry()
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-rail-row-720.png` })
    // Assert
    record(
      'in the Wiki reader at 720 px the open control of the right rail keeps its label on one line, its target wraps under the label without widening the control and keeps its line number whole, the outline is no narrower than the control and at least 160 px wide, and the output block keeps Change location on one line',
      entry,
      {
        isRow: entry.railDisplay === 'flex',
        isLabelOnOneLine: entry.labelLines === 1,
        doesTargetWrap: entry.targetLines >= 2,
        // Half a pixel of rounding between the label's text and the block around it.
        isTargetNoWiderThanLabel:
          entry.targetWidth <= entry.labelLineWidth + 0.5,
        isLineNumberWhole:
          entry.lineNumberText === ':95' && entry.lineNumberLines === 1,
        isOutlineNoNarrowerThanControl:
          entry.outlineWidth >= entry.controlWidth,
        isOutlineWideEnough: entry.outlineWidth >= 160,
        isOutputLabelOnOneLine: entry.outputLabelLines === 1,
        isChangeLocationOnOneLine: entry.changeLocationLines === 1,
        isRowInsideTheRail: entry.outputRightBeyondRailPx <= 0.5,
      },
    )
  }
  const measureNarrowestRow = async () => {
    // Arrange: the overview at 701 px, the narrowest window whose right rail is a row.
    await openWiki(701, 720)
    // Act
    const entry = await measureEntry()
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-rail-row-701.png` })
    // Assert
    record(
      'in the Wiki reader at 701 px, the narrowest window whose right rail is a row, the output block keeps Change location on one line, the outline is at least 160 px wide, the open control keeps its label on one line, and the row ends inside the rail and the page',
      entry,
      {
        isRow: entry.railDisplay === 'flex',
        isOutputLabelOnOneLine: entry.outputLabelLines === 1,
        isChangeLocationOnOneLine: entry.changeLocationLines === 1,
        isOutlineWideEnough: entry.outlineWidth >= 160,
        isLabelOnOneLine: entry.labelLines === 1,
        isRowInsideTheRail: entry.outputRightBeyondRailPx <= 0.5,
        hasPageNoSidewaysScroll: entry.pageScrollWidth <= entry.pageClientWidth,
      },
    )
  }
  const measureReadingColumnInRow = async () => {
    // Arrange: the overview at 720 px again, where the article and the composer scroll beside the chapter list. Act: the reading column is read with and without its room for focus rings, each control is focused with the keyboard, and a question is asked in between.
    await openWiki(720, 720)
    const measured = await measureReadingColumn('720')
    // Assert
    record(
      'in the Wiki reader at 720 px the room the article and the composer keep for focus rings moves nothing: every part of the reading column stands where it stands without the room, at rest it is drawn the same, and an open answer leaves it so',
      measured.room,
      roomChecks(measured.room),
    )
    record(
      'in the Wiki reader at 720 px the keyboard focus ring of every control of the article and the composer is whole, also of one the keyboard scrolled back from the edge: Relevant source files, a link of the article, the question field, Ask Codebook, the conversation with its buttons and a citation, and the connection line',
      measured.rings,
      ringChecks(measured.rings),
    )
  }
  const measureEntryInColumn = async () => {
    // Arrange: the same page at 1200 px, the column of the approved image; an outline entry and a chapter title cannot break.
    await openWiki(1200, 720)
    // Act
    const entry = await measureEntry()
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-rail-column-1200.png` })
    // Assert
    record(
      'in the Wiki reader at 1200 px the open control names the file and the line it opens under a link that holds the label alone and is described by them, keeps the colon and the line number on one line, and is no wider than the right rail, and neither the rail nor the chapter list scrolls sideways for an entry that cannot break',
      entry,
      {
        isColumn: entry.railDisplay === 'block',
        doesTextNameTheTarget: entry.entryText === options.expectedEntryText,
        doesLinkHoldTheLabelAlone: entry.linkText === 'Open in VS Code',
        isLinkDescribedByTheTarget:
          entry.linkDescription === options.expectedTargetText,
        isLabelOnOneLine: entry.labelLines === 1,
        isLineNumberWhole:
          entry.lineNumberText === ':95' && entry.lineNumberLines === 1,
        isControlInsideRail: entry.controlWidth <= entry.railClientWidth,
        hasRailNoSidewaysScroll: entry.railScrollWidth <= entry.railClientWidth,
        hasChapterListNoSidewaysScroll:
          entry.chaptersScrollWidth <= entry.chaptersClientWidth,
      },
    )
  }
  const measureEntryStates = async () => {
    // Arrange: still 1200 px, the pointer away from the entry.
    const readEntry = () =>
      page.evaluate(() => {
        const style = getComputedStyle(
          document.querySelector('.open-in-editor'),
        )
        return {
          background: style.backgroundColor,
          border: style.borderTopColor,
          filter: style.filter,
          transition: style.transitionDuration,
        }
      })
    await page.mouse.move(0, 0)
    const atRest = await readEntry()
    // Act: the pointer rests on the label, then on the target under it, where a press follows; the click is caught before it opens the editor's address.
    await page.hover('.open-in-editor a')
    const underPointerOnLabel = await readEntry()
    const targetCentre = await page.evaluate(() => {
      const box = document.querySelector('.open-target').getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.mouse.move(targetCentre.x, targetCentre.y)
    const underPointerOnTarget = await readEntry()
    const isLinkUnderPointerOnTarget = await page.evaluate(
      (point) =>
        document.elementFromPoint(point.x, point.y) ===
        document.querySelector('.open-in-editor a'),
      targetCentre,
    )
    await page.evaluate(() => {
      window.entryClick = { isOnLink: false, address: '' }
      document.addEventListener(
        'click',
        (event) => {
          event.preventDefault()
          window.entryClick = {
            isOnLink:
              event.target === document.querySelector('.open-in-editor a'),
            // An element that is no link has no address.
            address: event.target.getAttribute('href') ?? '',
          }
        },
        { capture: true, once: true },
      )
    })
    await page.mouse.down()
    const pressedOnTarget = await readEntry()
    await page.mouse.up()
    const click = await page.evaluate(() => window.entryClick)
    // Act: the keyboard focuses the entry's link, in the light and the dark theme.
    await page.mouse.move(0, 0)
    await focusWithKeyboard('.open-in-editor a')
    const ring = await page.evaluate(() => {
      const entry = document.querySelector('.open-in-editor')
      const link = entry.querySelector('a')
      const drawn = getComputedStyle(link, '::after')
      const entryBox = entry.getBoundingClientRect()
      return {
        isFocusedByKeyboard:
          document.activeElement === link && link.matches(':focus-visible'),
        linkOutlineStyle: getComputedStyle(link).outlineStyle,
        outlineOffset: drawn.outlineOffset,
        outlineWidth: drawn.outlineWidth,
        outlineStyle: drawn.outlineStyle,
        entryWidth: entryBox.width,
        entryHeight: entryBox.height,
        // The ring's box covers the block with its border.
        ringBoxWiderPx: Number.parseFloat(drawn.width) - entryBox.width,
        ringBoxHigherPx: Number.parseFloat(drawn.height) - entryBox.height,
      }
    })
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-entry-focus-light.png` })
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark'
    })
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-entry-focus-dark.png` })
    await page.evaluate(() => {
      delete document.documentElement.dataset.theme
    })
    // Assert: the light theme's border at rest, its second panel colour and link colour under the pointer, a darker block while pressed, and a ring that lies inside the whole block.
    record(
      'the open control of the right rail answers the pointer on its label and on its target with a fill and a link-coloured border, without a transition, darkens while pressed, follows its link from a press on the target, and its keyboard focus ring lies inside the whole block',
      {
        atRest,
        underPointerOnLabel,
        underPointerOnTarget,
        isLinkUnderPointerOnTarget,
        pressedOnTarget,
        click,
        ring,
      },
      {
        hasNoFillAtRest: atRest.background === 'rgba(0, 0, 0, 0)',
        hasBorderAtRest: atRest.border === 'rgb(216, 213, 207)',
        isFilledUnderPointer:
          underPointerOnLabel.background === 'rgb(239, 238, 236)',
        isBorderedUnderPointer:
          underPointerOnLabel.border === 'rgb(24, 91, 147)',
        hasNoTransition: underPointerOnLabel.transition === '0s',
        isFilledUnderPointerOnTarget:
          underPointerOnTarget.background === 'rgb(239, 238, 236)',
        isBorderedUnderPointerOnTarget:
          underPointerOnTarget.border === 'rgb(24, 91, 147)',
        isLinkUnderPointerOnTarget,
        isDarkenedWhilePressed: pressedOnTarget.filter === 'brightness(0.9)',
        isFilledWhilePressed:
          pressedOnTarget.background === 'rgb(239, 238, 236)',
        isPressOnTargetAClickOnTheLink: click.isOnLink,
        doesClickedLinkOpenASource: click.address.startsWith(
          'vscode://laststance.codebook/source?',
        ),
        doesClickedLinkNameTheTarget: click.address.includes(
          '&path=extension%2Fsrc%2FruntimeSupport%2Futils%2FremoveAbandonedProfiles.ts&line=95&',
        ),
        isFocusedByKeyboard: ring.isFocusedByKeyboard,
        hasLinkNoRingOfItsOwn: ring.linkOutlineStyle === 'none',
        isRingOffsetInside: ring.outlineOffset === '-2px',
        isRingTwoPixels: ring.outlineWidth === '2px',
        isRingSolid: ring.outlineStyle === 'solid',
        // Half a pixel of rounding between the block and the ring's box.
        isRingAsWideAsTheBlock: Math.abs(ring.ringBoxWiderPx) <= 0.5,
        isRingAsHighAsTheBlock: Math.abs(ring.ringBoxHigherPx) <= 0.5,
      },
    )
  }
  const measureRingsInColumns = async () => {
    // Arrange: still 1200 px, where the chapter list and the right rail scroll. Act: the keyboard focuses a chapter link, an outline link and the last link of the rail.
    const rings = {}
    for (const [name, selector] of [
      ['chapter', '.chapters a:not([aria-current])'],
      ['outline', '.outline a'],
      ['changeLocation', '.output a'],
    ]) {
      await focusWithKeyboard(selector)
      rings[name] = await focusRing(selector)
      await page.screenshot({
        path: `${options.output}/wiki-focus-${name}-1200.png`,
      })
    }
    // Assert
    record(
      'in the Wiki reader at 1200 px the keyboard focus ring of a chapter link, of an outline link and of the Change location link is whole: no side of it lies outside the column that scrolls',
      rings,
      Object.fromEntries(
        Object.entries(rings).flatMap(([name, ring]) => [
          [`${name}IsFocusedByKeyboard`, ring.isFocusedByKeyboard],
          [`${name}RingLeftIsInside`, ring.leftInsideClipPx >= 0],
          [`${name}RingRightIsInside`, ring.rightInsideClipPx >= 0],
        ]),
      ),
    )
  }
  const measureRingsAtRailEdges = async () => {
    // Arrange: still 1200 px, where the outline of forty entries makes the rail scroll. Act: the link at the rail's end and the button at its start are each scrolled half out of sight, and the keyboard focuses them.
    const rings = await ringsOf(
      [
        ['changeLocationScrolledToTheBottom', '.output a', 'bottom'],
        ['updateButtonScrolledToTheTop', '.wiki-update', 'top'],
      ],
      'wiki-focus-1200',
    )
    // Assert
    record(
      'in the Wiki reader at 1200 px a control of the right rail that the keyboard scrolls back from the upper or the lower edge keeps its whole focus ring: Update LLM Wiki and Change location',
      rings,
      ringChecks(rings),
    )
  }
  const measureReadingColumnInColumns = async () => {
    // Arrange: the overview at 1200 px again, where the article and the composer scroll between the chapter list and the rail. Act: the reading column is read with and without its room for focus rings, each control is focused with the keyboard, and a question is asked in between.
    await openWiki(1200, 720)
    const measured = await measureReadingColumn('1200')
    // Assert
    record(
      'in the Wiki reader at 1200 px the room the article and the composer keep for focus rings moves nothing: every part of the reading column stands where it stands without the room, at rest it is drawn the same, and an open answer leaves it so',
      measured.room,
      roomChecks(measured.room),
    )
    record(
      'in the Wiki reader at 1200 px the keyboard focus ring of every control of the article and the composer is whole, also of one the keyboard scrolled back from the edge: Relevant source files, a link of the article, the question field, Ask Codebook, the conversation with its buttons and a citation, and the connection line',
      measured.rings,
      ringChecks(measured.rings),
    )
  }
  const followConversationOverChapters = async () => {
    // Arrange: at 1280 x 800 a question whose words are markup, asked on the overview while the check's reader holds its answer back.
    await openWiki(1280, 800)
    await clearConversation()
    const withoutAQuestion = await page.evaluate(() => ({
      isConversationHidden:
        document.querySelector('.wiki-conversation').getClientRects().length ===
        0,
      composerChildren: [...document.querySelector('.composer').children]
        .filter((child) => child.getClientRects().length > 0)
        .map((child) => child.tagName),
    }))
    /** Reads the button of the question form as it is drawn: its words, its left and right edge and its height. */
    const questionButton = () =>
      page.evaluate(() => {
        const element = document.querySelector('.question-row button')
        const { left, right, height } = element.getBoundingClientRect()
        return { words: element.textContent, edges: [left, right, height] }
      })
    const askButton = await questionButton()
    await page.fill('.composer textarea', options.heldQuestion)
    await page.click('.composer button[type=submit]')
    await page.waitForFunction(
      () =>
        document.querySelector('.question-row button').textContent === 'Stop',
    )
    const stopButton = await questionButton()
    record(
      'the button of the question form keeps its edges when Ask Codebook becomes Stop, so it does not move away from under the pointer',
      { askButton, stopButton },
      {
        areTheWordsAskAndStop:
          askButton.words === 'Ask Codebook' && stopButton.words === 'Stop',
        doTheEdgesStay: askButton.edges.join() === stopButton.edges.join(),
      },
    )
    // Act: another chapter opens while the question runs; there it is stopped, the conversation is folded, and it is cleared.
    await page.click('.chapters a[href$="chapter-3.html"]')
    await page.waitForFunction(
      () =>
        document.querySelector('.question-row button').textContent === 'Stop',
    )
    const inTheNextChapter = await page.evaluate(() => ({
      address: location.pathname.split('/').at(-1),
      question: document.querySelector('.wiki-question').textContent,
      elementsOfTheQuestion:
        document.querySelector('.wiki-question').childElementCount,
      state: document.querySelector('.wiki-turn-state').textContent,
    }))
    await page.screenshot({
      path: `${options.output}/wiki-conversation-running.png`,
    })
    await page.click('.question-row button')
    await page.waitForFunction(
      () =>
        document.querySelector('.wiki-turn-state').textContent === 'Stopped.',
    )
    const announced = await page.evaluate(
      () =>
        document.querySelector('[data-codebook-question-status]').textContent,
    )
    await page.click('.wiki-conversation-fold')
    await page.reload()
    await page.waitForSelector('.wiki-conversation-fold')
    const isStillFolded = await page.evaluate(
      () => document.querySelector('.wiki-turns').getClientRects().length === 0,
    )
    await page.click('.wiki-conversation-clear')
    await page.waitForFunction(
      () =>
        document.querySelector('.wiki-conversation').getClientRects().length ===
        0,
    )
    const isFieldFocused = await page.evaluate(
      () =>
        document.activeElement === document.querySelector('.composer textarea'),
    )
    // Assert
    record(
      'a page of the Wiki shows no conversation before the first question; a running question goes on in the next chapter, shows its words as text, is stopped there, stays folded after a reload, and Clear conversation leaves the page as before with the focus in the field',
      {
        withoutAQuestion,
        inTheNextChapter,
        announced,
        isStillFolded,
        isFieldFocused,
      },
      {
        isConversationHiddenAtFirst: withoutAQuestion.isConversationHidden,
        doesComposerHoldTheFormAndTheConnectionAlone:
          withoutAQuestion.composerChildren.join() === 'FORM,DETAILS',
        isInAnotherChapter: inTheNextChapter.address === 'chapter-3.html',
        isTheQuestionThere: inTheNextChapter.question === options.heldQuestion,
        isTheQuestionText: inTheNextChapter.elementsOfTheQuestion === 0,
        doesTheQuestionStillRun: /^Choosing files… \d+ s$/.test(
          inTheNextChapter.state,
        ),
        isTheStopAnnounced: announced === 'Stopped.',
        isStillFolded,
        isFieldFocused,
      },
    )
  }
  const drawAnswerWithMarkup = async () => {
    // Arrange: 1280 x 800 and no turn. Act: a question whose answer holds every kind of block, and markup, is asked; the page is then read at 960 x 600 too.
    await openWiki(1280, 800)
    await clearConversation()
    await page.fill('.composer textarea', options.markupQuestion)
    await page.click('.composer button[type=submit]')
    await page.waitForSelector('.wiki-answer pre')
    const drawn = await page.evaluate(() => {
      const answer = document.querySelector('.wiki-answer')
      return {
        blocks: [...answer.children].map((element) => element.tagName),
        elements: [
          ...new Set(
            [...answer.querySelectorAll('*')].map((element) => element.tagName),
          ),
        ].sort(),
        links: [...answer.querySelectorAll('a')].map(
          (link) => link.getAttribute('href').split('?')[0],
        ),
        chip: answer.querySelector('a').textContent,
        shownAsText: [...answer.querySelectorAll('p')]
          .slice(-3)
          .map((paragraph) => paragraph.textContent),
        didScriptRun: 'answerScriptRuns' in window,
      }
    })
    const sharesOfTheColumn = {}
    for (const [width, height] of [
      [1280, 800],
      [960, 600],
    ]) {
      await page.setViewportSize({ width, height })
      sharesOfTheColumn[`${width}x${height}`] = await page.evaluate(() => {
        const heightOf = (selector) =>
          document.querySelector(selector).getBoundingClientRect().height
        // The 5 px below the composer are the room for its focus rings, outside the column.
        return (heightOf('.composer') - 5) / heightOf('.reading-column')
      })
      await page.screenshot({
        path: `${options.output}/wiki-conversation-answer-${width}.png`,
      })
    }
    await clearConversation()
    // Assert
    record(
      'an answer is drawn in headings, lists, quotes, tables and code with a link beside its sentence, its markup shows as text and runs nothing, its only links open a source line in the editor, and the conversation leaves the article at least two fifths of the column at 1280 x 800 and 960 x 600',
      { drawn, sharesOfTheColumn },
      {
        isEveryBlockDrawn:
          drawn.blocks.join() === 'H5,P,OL,BLOCKQUOTE,TABLE,PRE,P,P,P',
        areThereNoOtherElements:
          drawn.elements.join() ===
          'A,BLOCKQUOTE,CODE,H5,LI,OL,P,PRE,STRONG,TABLE,TD,TH,TR,UL',
        isTheOneLinkASourceLine:
          drawn.links.join() === 'vscode://laststance.codebook/source',
        isTheChipBesideTheSentence: drawn.chip === 'a.ts:1',
        isMarkupShownAsText:
          drawn.shownAsText.join('\n') ===
          '<script>window.answerScriptRuns = true</script>\n<img src="x" onerror="window.answerScriptRuns = true">\n[a link](javascript:window.answerScriptRuns=true) ![an image](https://other.example/a.png)',
        didNoScriptRun: !drawn.didScriptRun,
        doesTheArticleKeepItsShare: Object.values(sharesOfTheColumn).every(
          (share) => share <= 0.605,
        ),
      },
    )
  }
  const measureAnswerRing = async () => {
    // Arrange: still 1200 px with the answer of the question open. Act: the keyboard focuses the list of the conversation, which scrolls and is in the tab order for that.
    await focusWithKeyboard('.wiki-turns')
    const ring = await focusRing('.wiki-turns')
    await page.screenshot({
      path: `${options.output}/wiki-focus-answer-1200.png`,
    })
    // Assert: the ring in the light theme's link colour, drawn inside the list, whose sides lie at the composer's edge.
    record(
      'in the Wiki reader at 1200 px the conversation has the reader’s own keyboard focus ring, 2 px in the link colour, drawn inside its own box and whole inside the composer',
      ring,
      {
        isFocusedByKeyboard: ring.isFocusedByKeyboard,
        isRingSolid: ring.outlineStyle === 'solid',
        isRingTwoPixels: ring.outlineWidth === '2px',
        isRingInsideTheBox: ring.outlineOffset === '-2px',
        isRingInTheLinkColour: ring.outlineColor === 'rgb(24, 91, 147)',
        isComposerTheScroller: ring.scroller === 'composer',
        isRingLeftInside: ring.leftInsideClipPx >= 0,
        isRingRightInside: ring.rightInsideClipPx >= 0,
        isRingTopInside: ring.topInsideClipPx >= 0,
        isRingBottomInside: ring.bottomInsideClipPx >= 0,
      },
    )
  }
  const measureRailWithRefusal = async () => {
    // Arrange: the check's reader answers a refused start, the state the owned clone's native check W-3 met. Act: the page is loaded at 960 x 600 and words that state itself, with its output line.
    await answerUpdateStatus('refused')
    await openWiki(960, 600)
    await page.waitForSelector(
      '[data-codebook-update-status][data-state=failed]',
    )
    const measured = await measureRail()
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-rail-refusal-960x600.png` })
    // Assert
    record(
      'in the Wiki reader at 960 x 600 the right rail is at most 45vh high and shows the whole sentence of a refused update and its output line without a scrollbar, while a long outline scrolls inside 160 px',
      measured,
      {
        ...railChecks(measured),
        isSentenceOfTheRefusal:
          measured.statusText.startsWith('Update failed at '),
        doesSentenceSayWhatHeldThen: measured.statusText.endsWith(
          'choose Update anyway in the editor’s notification. Nothing had been replaced by then.',
        ),
        doesPanelNameTheOutput:
          measured.outputLine === 'Output: .codebook/wiki',
        isRailAtMost45vh:
          measured.rail.height <= measured.viewportHeight * 0.45,
      },
    )
  }
  /** Measures the rail at 960 x 600 with the watch-bound and learner-file end sentences: the end of a VS Code watch at its bound and a VS Code update that stopped on twelve files of the learner's, each with a chat that goes on and the steps for it. The refusal's sentence, with the end of an update somebody else may still publish, is measured by the step before. @example await measureRailWithStoppedWatchEnds() */
  const measureRailWithStoppedWatchEnds = async () => {
    // Arrange: the check's reader answers a VS Code watch that passed its 15 minutes while the chat still works. Act: the page is loaded at 960 x 600 and words that state itself.
    await answerUpdateStatus('watchPastItsBound')
    await openWiki(960, 600)
    await page.waitForSelector(
      '[data-codebook-update-status][data-state=timed-out]',
    )
    const atTheBound = await measureRail()
    await page.locator('.right-rail').screenshot({
      path: `${options.output}/wiki-rail-watch-past-its-bound-960x600.png`,
    })
    // Assert
    record(
      'in the Wiki reader at 960 x 600 the right rail is at most 45vh high and shows the whole sentence of a VS Code watch that passed its 15 minutes, with the steps for a chat that waits, still works or stopped, and its output line without a scrollbar',
      atTheBound,
      {
        ...railChecks(atTheBound),
        isSentenceOfTheBound: atTheBound.statusText.startsWith(
          'No new site appeared within 15 minutes, so Codebook stopped watching at ',
        ),
        doesSentenceNameEveryStep: atTheBound.statusText.endsWith(
          '. Nothing had been replaced by then. Check the VS Code chat: answer it if it waits for you; let it finish if it is still working (it can still publish, and the Wiki page says when it has). If it stopped or reported a problem, press Update LLM Wiki, then Update anyway in the editor’s notification if Codebook still waits for that chat.',
        ),
        doesPanelNameTheOutput:
          atTheBound.outputLine === 'Output: .codebook/wiki',
        isRailAtMost45vh:
          atTheBound.rail.height <= atTheBound.viewportHeight * 0.45,
      },
    )
    // Arrange: the check's reader answers a VS Code update that stopped on twelve files of the learner's. Act: the page is loaded at 960 x 600; the list of the files stays closed.
    await answerUpdateStatus('learnerFiles')
    await openWiki(960, 600)
    await page.waitForSelector(
      '[data-codebook-update-status][data-state=conflict]',
    )
    const onLearnerFiles = await measureRail()
    await page.locator('.right-rail').screenshot({
      path: `${options.output}/wiki-rail-learner-files-960x600.png`,
    })
    // Assert
    record(
      'in the Wiki reader at 960 x 600 the right rail is at most 45vh high and shows the whole sentence of a VS Code update that stopped on twelve files of the learner’s, with the chat that was not stopped, and its output line without a scrollbar',
      onLearnerFiles,
      {
        ...railChecks(onLearnerFiles),
        isSentenceOfTheStop:
          onLearnerFiles.statusText.startsWith('Update stopped at '),
        doesSentenceNameThreeFilesAndCountTheRest:
          onLearnerFiles.statusText.includes(
            'it would overwrite your own files in the Wiki folder (pages/reference/changed-by-hand-1.html, pages/reference/changed-by-hand-2.html, pages/reference/changed-by-hand-3.html and 9 more).',
          ),
        doesSentenceNameTheChat: onLearnerFiles.statusText.endsWith(
          ' Nothing was replaced. Move or rename them. The VS Code chat was not stopped: answer it and it can publish, or stop it and press Update LLM Wiki, then Update anyway if Codebook still waits for it. The full list is below.',
        ),
        doesPanelNameTheOutput:
          onLearnerFiles.outputLine === 'Output: .codebook/wiki',
        doesDetailOfferEveryFile:
          onLearnerFiles.detailSummary === 'Show all 12 files',
        isDetailClosed: !onLearnerFiles.isDetailOpen,
        isRailAtMost45vh:
          onLearnerFiles.rail.height <= onLearnerFiles.viewportHeight * 0.45,
      },
    )
  }
  const measureRailWithOpenDetail = async () => {
    // Arrange: the check's reader answers a conflict of twelve pages changed by hand, and the page is loaded at 960 x 600. Act: a press opens the list of the files.
    await answerUpdateStatus('conflict')
    await openWiki(960, 600)
    await page.waitForSelector(
      '[data-codebook-update-status][data-state=conflict]',
    )
    const beforeThePress = await measureRail()
    await page.click('[data-codebook-update-detail] > summary')
    const measured = await measureRail()
    await page.screenshot({
      path: `${options.output}/wiki-page-conflict-detail-960x600.png`,
    })
    // Assert: the page as it shows the conflict keeps the bound of 45vh and the article's room. With the list open the rail is higher than 45vh: its height is recorded here and reported with the row (132), not asserted; what is asserted of the open list is what bounds it: 84 px, scrolling inside, and no more than that added to the rail.
    record(
      'in the Wiki reader at 960 x 600 the page of a conflict of twelve files shows its whole sentence and its output line in a rail of at most 45vh, and the list of the files, opened by a press, scrolls inside 84 px (14vh) and adds no more than that to the rail',
      { beforeThePress, measured },
      {
        ...railChecks(beforeThePress),
        isSentenceOfTheConflict: beforeThePress.statusText.startsWith(
          'Update not started (',
        ),
        doesSentenceNameThreeFilesAndCountTheRest:
          beforeThePress.statusText.includes(
            'pages/reference/changed-by-hand-3.html and 9 more',
          ),
        doesPanelNameTheOutput:
          beforeThePress.outputLine === 'Output: .codebook/wiki',
        doesDetailOfferEveryFile:
          beforeThePress.detailSummary === 'Show all 12 files',
        isDetailClosedBeforeThePress: !beforeThePress.isDetailOpen,
        isRailAtMost45vhBeforeThePress:
          beforeThePress.rail.height <= beforeThePress.viewportHeight * 0.45,
        isDetailOpenedByThePress: measured.isDetailOpen,
        isDetailAtMost84: measured.detail.height <= 84,
        doesDetailScrollInside:
          measured.detail.scrollHeight > measured.detail.clientHeight,
        doesTheOpenListAddAtMost84:
          measured.rail.height - beforeThePress.rail.height <= 84,
        hasRailNoScrollWithTheList:
          measured.rail.scrollHeight <= measured.rail.clientHeight,
        isPanelInsideRailWithTheList: measured.panelBottomBelowRailBottom <= 0,
        isSentenceWholeWithTheList:
          measured.status.scrollHeight <= measured.status.clientHeight,
      },
    )
  }
  const measureDetailSummaryRingInRow = async () => {
    // Arrange: still 960 px with the open detail, which scrolls there. Act: the keyboard focuses the detail's summary.
    await focusWithKeyboard('[data-codebook-update-detail] > summary')
    const ring = await focusRing('[data-codebook-update-detail] > summary')
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-focus-detail-960.png` })
    // Assert
    record(
      'in the Wiki reader at 960 px the keyboard focus ring of the summary of an open update detail lies inside the detail that scrolls',
      ring,
      {
        isFocusedByKeyboard: ring.isFocusedByKeyboard,
        isDetailTheScroller: ring.scroller === 'DETAILS',
        isRingLeftInside: ring.leftInsideClipPx >= 0,
        isRingRightInside: ring.rightInsideClipPx >= 0,
        isRingTopInside: ring.topInsideClipPx >= 0,
        isRingBottomInside: ring.bottomInsideClipPx >= 0,
      },
    )
  }
  const measureOutlineRingInRow = async () => {
    // Arrange: still 960 px, where the outline is the scroller. Act: the keyboard focuses an outline link.
    await focusWithKeyboard('.outline a')
    const ring = await focusRing('.outline a')
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-focus-outline-960.png` })
    // Assert
    record(
      'in the Wiki reader at 960 px the keyboard focus ring of an outline link lies inside the outline that scrolls',
      ring,
      {
        isFocusedByKeyboard: ring.isFocusedByKeyboard,
        isOutlineTheScroller: ring.scroller === 'NAV',
        isRingLeftInside: ring.leftInsideClipPx >= 0,
        isRingRightInside: ring.rightInsideClipPx >= 0,
      },
    )
  }
  /** Reads where the focus ring of a link lies against its text: the room between the ring's inner edge and the text on the left and on the right (the ring of an outline offset inwards lies inside the link's box), and where the text starts against the list the link stands in, so a ring that clears the text by moving it shows. @example await ringAgainstText('.outline a') // => { leftRoomPx: 3, rightRoomPx: 120.4, textFromListPx: 0, … } */
  const ringAgainstText = (selector) =>
    page.evaluate((focused) => {
      const tenths = (pixels) => Math.round(pixels * 10) / 10
      const element = document.querySelector(focused)
      const offsetPx = Number.parseFloat(
        getComputedStyle(element).outlineOffset,
      )
      const box = element.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(element)
      const text = range.getBoundingClientRect()
      return {
        label: element.textContent,
        leftRoomPx: tenths(text.left - (box.left - offsetPx)),
        rightRoomPx: tenths(box.right + offsetPx - text.right),
        textFromListPx: tenths(
          text.left - element.closest('ul').getBoundingClientRect().left,
        ),
      }
    }, selector)
  const measureRingsAgainstTheirText = async () => {
    // Arrange: the page of the pass at the two sizes of the design review, 1440 x 900 (three columns) and 960 x 800 (the rail a row, the outline its own scroller). Act: the keyboard focuses an outline link, the outline link whose title cannot break, a chapter link and the chapter link whose title cannot break.
    const measured = {}
    for (const [width, height] of [
      [1440, 900],
      [960, 800],
    ]) {
      await openWiki(width, height)
      for (const [name, selector, listStartPx] of [
        ['outline', '.outline li:nth-child(1) a', 0],
        ['unbreakableOutline', '.outline li:nth-child(2) a', 0],
        ['chapter', '.chapters a[href$="chapter-1.html"]', 8],
        ['unbreakableChapter', '.chapters a[href$="chapter-6.html"]', 8],
      ]) {
        await focusWithKeyboard(selector)
        measured[`${name}At${width}`] = {
          listStartPx,
          ...(await focusRing(selector)),
          ...(await ringAgainstText(selector)),
        }
      }
      await page.screenshot({
        path: `${options.output}/wiki-ring-against-text-${width}.png`,
      })
    }
    // Assert
    record(
      'in the Wiki reader at 1440 x 900 and 960 x 800 the keyboard focus ring of an outline link and of a chapter link, also of one whose title cannot break, leaves at least 2 px between the ring and the text on both sides, the text starts where it starts without the ring, and the ring lies inside the part that scrolls',
      measured,
      Object.fromEntries(
        Object.entries(measured).flatMap(([name, link]) => [
          [`${name}IsFocusedByKeyboard`, link.isFocusedByKeyboard],
          [`${name}RingClearsTheTextAtTheLeft`, link.leftRoomPx >= 2],
          [`${name}RingClearsTheTextAtTheRight`, link.rightRoomPx >= 2],
          // Half a pixel of rounding between the list and the text.
          [
            `${name}TextStartsWhereItStarts`,
            Math.abs(link.textFromListPx - link.listStartPx) <= 0.5,
          ],
          [`${name}RingLeftIsInside`, link.leftInsideClipPx >= 0],
          [`${name}RingRightIsInside`, link.rightInsideClipPx >= 0],
        ]),
      ),
    )
  }
  const measureLongTargetInRow = async () => {
    // Arrange: a page whose rail entry names a path of about 200 characters, at 960 x 600, with no update result in the panel.
    await openWiki(960, 600, options.longSourcePage)
    /** Reads the entry and the rail as they stand: how high the rail and the entry are, how much of the target shows, and whether the pointer rests on the entry. */
    const readEntry = () =>
      page.evaluate(() => {
        const tenths = (pixels) => Math.round(pixels * 10) / 10
        const entry = document.querySelector('.open-in-editor')
        const target = entry.querySelector('.open-target')
        return {
          railHeight: tenths(
            document.querySelector('.right-rail').getBoundingClientRect()
              .height,
          ),
          entryHeight: tenths(entry.getBoundingClientRect().height),
          targetHeight: tenths(target.getBoundingClientRect().height),
          targetContentHeight: target.scrollHeight,
          isTargetShownWhole: target.scrollHeight <= target.clientHeight,
          isPointerOnTheEntry: entry.matches(':hover'),
          viewportHeight: window.innerHeight,
        }
      })
    // Act: the page at rest, then the pointer on the entry, then the keyboard focus on its link.
    await page.mouse.move(0, 0)
    const atRest = await readEntry()
    const description = await page.evaluate(() => {
      const link = document.querySelector('.open-in-editor a')
      const described = document.getElementById(
        link.getAttribute('aria-describedby'),
      )
      return described ? described.textContent : null
    })
    await page
      .locator('.right-rail')
      .screenshot({ path: `${options.output}/wiki-rail-long-target-960.png` })
    await page.hover('.open-in-editor a')
    const underPointer = await readEntry()
    await page.mouse.move(0, 0)
    await focusWithKeyboard('.open-in-editor a')
    const withKeyboardFocus = await readEntry()
    await page.locator('.right-rail').screenshot({
      path: `${options.output}/wiki-rail-long-target-focus-960.png`,
    })
    // Assert: eight lines of the target's 17.4 px are 139.2 px.
    record(
      'in the Wiki reader at 960 x 600 the rail entry of a source whose path is about 200 characters long shows eight lines of the path at rest, so the rail stays at most 45vh high, describes its link by the whole path, and shows the whole path while the pointer rests on it or its link has the keyboard focus',
      { atRest, description, underPointer, withKeyboardFocus },
      {
        isRailAtMost45vhAtRest:
          atRest.railHeight <= atRest.viewportHeight * 0.45,
        isTargetAtMostEightLinesAtRest: atRest.targetHeight <= 139.2,
        isTargetCutAtRest: !atRest.isTargetShownWhole,
        isLinkDescribedByTheWholePath:
          description === options.expectedLongTargetText,
        isTargetWholeUnderPointer: underPointer.isTargetShownWhole,
        doesPointerStayOnTheEntry: underPointer.isPointerOnTheEntry,
        isTargetWholeWithKeyboardFocus: withKeyboardFocus.isTargetShownWhole,
      },
    )
  }
  /** Reads the rail entry of the open page as Chrome's accessibility tree gives it to assistive technology, through the browser's debugging protocol: the role, the name and the description Chrome computed for its link, and, in the entry's order, every text of the entry the tree does not ignore. @example (await entryInAccessibilityTree()).description // => 'package.json:31' */
  const entryInAccessibilityTree = async () => {
    const accessibility = await page.context().newCDPSession(page)
    try {
      const { root } = await accessibility.send('DOM.getDocument')
      const nodeIdOf = async (selector) =>
        (
          await accessibility.send('DOM.querySelector', {
            nodeId: root.nodeId,
            selector,
          })
        ).nodeId
      const {
        nodes: [link],
      } = await accessibility.send('Accessibility.getPartialAXTree', {
        nodeId: await nodeIdOf('p.open-in-editor a'),
        fetchRelatives: false,
      })
      // The query answers the texts the tree ignores too, flagged; such a text reaches no assistive technology.
      const { nodes: texts } = await accessibility.send(
        'Accessibility.queryAXTree',
        { nodeId: await nodeIdOf('p.open-in-editor'), role: 'StaticText' },
      )
      return {
        role: link.role.value,
        name: link.name.value,
        // A link without a description has no such property.
        description: link.description?.value ?? null,
        texts: texts
          .filter((text) => !text.ignored)
          .map((text) => text.name.value),
      }
    } finally {
      await accessibility.detach()
    }
  }
  /** The checks of a rail entry read by {@link entryInAccessibilityTree}: a link named after the editor and described by the file and line it opens exactly as written, without a space at a point where the shown target may wrap, and no other text of the entry for assistive technology than that label and that file and line. @example entryAccessibilityChecks(read, 'package.json:31').isDescribedByTheFileAndLineAsWritten // => true */
  const entryAccessibilityChecks = (read, fileAndLine) => ({
    isLink: read.role === 'link',
    isNamedOpenInVsCode: read.name === 'Open in VS Code',
    isDescribedByTheFileAndLineAsWritten: read.description === fileAndLine,
    doesEntryGiveTheLabelAndTheFileAndLineAlone:
      JSON.stringify(read.texts) ===
      JSON.stringify(['Open in VS Code', fileAndLine]),
  })
  const readEntryFromAccessibilityTree = async () => {
    // Arrange: the page of the pass at 1200 px, whose entry opens a path of four folders; the shown target may wrap after each slash and before the colon.
    await openWiki(1200, 720)
    // Act
    const read = await entryInAccessibilityTree()
    // Assert
    record(
      'Chrome’s accessibility tree gives the open control of the right rail as a link named Open in VS Code and described by the file and line it opens as written, extension/src/runtimeSupport/utils/removeAbandonedProfiles.ts:95, with no space where the shown path may wrap, and the entry gives assistive technology no other text than the label and that file and line',
      read,
      entryAccessibilityChecks(
        read,
        'extension/src/runtimeSupport/utils/removeAbandonedProfiles.ts:95',
      ),
    )
  }
  const readPackageManifestEntriesFromAccessibilityTree = async () => {
    // Arrange: the three pages whose entry opens package.json line 31, in the shapes of this publisher, of 0.2.29.0 and of the builds of Cycle 0046 before finding 600, each at 1200 px. Act: the entry of each is read.
    const readOn = async (pagePath) => {
      await openWiki(1200, 720, pagePath)
      return entryInAccessibilityTree()
    }
    const asPublished = await readOn(options.packageManifestPages.asPublished)
    const inTheShellOf02290 = await readOn(
      options.packageManifestPages.inTheShellOf02290,
    )
    const describedByItsShownTarget = await readOn(
      options.packageManifestPages.describedByItsShownTarget,
    )
    // Assert
    record(
      'Chrome’s accessibility tree gives the open control of a page whose first source is package.json line 31, as this publisher prints it, as a link named Open in VS Code and described by package.json:31 with no space before the colon, and the entry gives assistive technology no other text than the label and that file and line',
      asPublished,
      entryAccessibilityChecks(asPublished, 'package.json:31'),
    )
    record(
      'Chrome’s accessibility tree gives the open control the reader completes on a page in the shell of 0.2.29.0 whose first source is package.json line 31 as a link named Open in VS Code and described by package.json:31 with no space before the colon, and the entry gives assistive technology no other text than the label and that file and line',
      inTheShellOf02290,
      entryAccessibilityChecks(inTheShellOf02290, 'package.json:31'),
    )
    record(
      'Chrome’s accessibility tree gives the open control of a page published by a build of Cycle 0046 before finding 600, whose link was described by the target shown beside it with its wrap point, as a link named Open in VS Code and described by package.json:31 with no space before the colon once the reader serves it, and the entry gives assistive technology no other text than the label and that file and line',
      describedByItsShownTarget,
      entryAccessibilityChecks(describedByItsShownTarget, 'package.json:31'),
    )
  }
  const measureSingleColumn = async () => {
    // Arrange: the check's reader answers no update result again; the overview at 640 px, the single column, with an open detail in its panel. Act: the rail's rules are read.
    await answerUpdateStatus('idle')
    await openWiki(640, 720)
    await page.evaluate(() => {
      const detail = document.createElement('details')
      detail.setAttribute('data-codebook-update-detail', '')
      detail.setAttribute('open', '')
      document.querySelector('[data-codebook-update-status]').after(detail)
    })
    const column = await page.evaluate(() => {
      const styleOf = (selector) =>
        getComputedStyle(document.querySelector(selector))
      const rail = styleOf('.right-rail')
      const outline = styleOf('.right-rail nav')
      return {
        railDisplay: rail.display,
        railMaxHeight: rail.maxHeight,
        railOverflow: rail.overflowY,
        outlineMaxHeight: outline.maxHeight,
        outlineOverflow: outline.overflowY,
        outlineMinWidth: outline.minWidth,
        detailMaxHeight: styleOf('[data-codebook-update-detail]').maxHeight,
        entryMarginBottom: styleOf('.open-in-editor').marginBottom,
        outputMinWidth: styleOf('.right-rail .output').minWidth,
        composerMaxHeight: styleOf('.composer').maxHeight,
        composerPaddingBottom: styleOf('.composer').paddingBottom,
        composerMarginBottom: styleOf('.composer').marginBottom,
      }
    })
    // Assert
    record(
      'in the Wiki reader at 640 px the single column keeps its rail and its composer as before: no cap on the rail, the outline or an open detail, the open control has its margin, the output block may shrink, and the composer has no height limit and its own bottom padding',
      column,
      {
        isBlock: column.railDisplay === 'block',
        hasRailNoCap: column.railMaxHeight === 'none',
        doesRailKeepItsOverflow: column.railOverflow === 'auto',
        hasOutlineNoCap: column.outlineMaxHeight === 'none',
        doesOutlineNotScroll: column.outlineOverflow === 'visible',
        hasOutlineNoMinimumWidth: column.outlineMinWidth === '0px',
        hasDetailNoCap: column.detailMaxHeight === 'none',
        hasEntryItsMargin: column.entryMarginBottom === '16px',
        hasOutputNoMinimumWidth: column.outputMinWidth === '0px',
        hasComposerNoHeightLimit: column.composerMaxHeight === 'none',
        hasComposerItsBottomPadding: column.composerPaddingBottom === '9.6px',
        hasComposerNoBottomMargin: column.composerMarginBottom === '0px',
      },
    )
  }
  const measureMissingPage = async () => {
    // Arrange: every change of the missing-page line is logged from the first moment of the next document.
    await page.addInitScript(() => {
      window.missingPageLog = []
      const factsOf = (line) => ({
        text: line.textContent,
        role: line.getAttribute('role'),
        height: line.getBoundingClientRect().height,
        isFirstOfReadingColumn:
          line.parentElement.matches('.reading-column') &&
          line.previousElementSibling === null,
      })
      const note = (event) => {
        const line = document.querySelector('[data-codebook-missing-page]')
        window.missingPageLog.push({
          event,
          atMs: Math.round(performance.now()),
          title: document.title,
          ...(line ? factsOf(line) : { text: null }),
        })
      }
      new MutationObserver(() => {
        const line = document.querySelector('[data-codebook-missing-page]')
        if (!line) return
        // The first record of the line is its insertion; a later one with another text is its sentence.
        if (window.missingPageLog.length === 0) note('inserted')
        else if (line.textContent !== window.missingPageLog.at(-1).text)
          note('text')
      }).observe(document, { childList: true, subtree: true })
      window.addEventListener('load', () => note('load'))
    })
    // Act: the address of a page the Wiki does not have; the reader answers with the overview.
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(`${options.url}pages/removed.html`)
    await page.waitForFunction(() =>
      window.missingPageLog.some((entry) => entry.event === 'load'),
    )
    // Three times the delay after the load: a sentence that has not arrived by then is reported by the case, not by a wait that ran out.
    await page.waitForTimeout(450)
    const missingPage = await page.evaluate(() => {
      const logged = (event) =>
        window.missingPageLog.find((entry) => entry.event === event) ?? {}
      return {
        log: window.missingPageLog,
        inserted: logged('inserted'),
        loaded: logged('load'),
        worded: logged('text'),
        address: location.pathname.split('/').at(-1) + location.search,
        focused: document.activeElement.tagName,
      }
    })
    await page.screenshot({ path: `${options.output}/wiki-missing-page.png` })
    // Assert
    const { inserted, loaded, worded } = missingPage
    record(
      'the overview opened in place of a missing page has its status line in the page, empty and without a box, before the line gets its sentence 150 ms after the load, and names the missing page in the document title at once',
      missingPage,
      {
        isInsertedEmpty: inserted.text === '',
        isInsertedAsStatus: inserted.role === 'status',
        hasEmptyLineNoBox: inserted.height === 0,
        isFirstOfReadingColumn: inserted.isFirstOfReadingColumn === true,
        doesTitleCarryTheNotice:
          inserted.title ===
          'Page not in this Wiki · Overview · sample DeepWiki',
        isEmptyAtLoad: loaded.text === '',
        isWordedAfterTheDelay: worded.atMs - loaded.atMs >= 150,
        isSentenceWhole:
          worded.text ===
          'The page pages/removed.html is not in this Wiki. The last update may have removed it. This is the overview.',
        doesAddressForgetThePage: missingPage.address === 'index.html',
        isFocusNotMoved: missingPage.focused === 'BODY',
      },
    )
  }
  /** Uses one of the two pages whose headings carry the reader's ids as a learner does (an outline entry, the theme button, a question) and reads what the reader's own elements are then: how often each id stands in the page, where the outline entry led, whether the answer shows, what labels the question field, what describes the rail entry's link, and the ids the reader gave its status region and that description. @example (await useReaderOn('pages/reader-ids.html')).idCounts['qa-form'] // => 1 */
  const useReaderOn = async (pagePath) => {
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(`${options.url}${pagePath}`)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-codebook-freshness]').textContent ===
        'Source changed · Update available',
    )
    await page.click('.outline a:text-is("Section qa-form")')
    const afterTheOutlineEntry = await page.evaluate(() => {
      const target = document.querySelector(':target')
      return {
        fragment: location.hash,
        targetTag: target ? target.tagName : null,
        targetText: target ? target.textContent : null,
      }
    })
    await page.click('button#theme-toggle')
    const themeAfterTheButton = await page.evaluate(
      () => document.documentElement.dataset.theme ?? null,
    )
    await page.click('button#theme-toggle')
    await page.fill('.composer textarea', options.question)
    await page.click('.composer button[type=submit]')
    // The answer's citation is in the page once the reader answered; a page that lost its form to a heading is read as it stands after two seconds.
    await page
      .waitForSelector('.wiki-sources a', { state: 'attached', timeout: 2_000 })
      .catch(() => null)
    const read = await page.evaluate((readerIds) => {
      const countOf = (id) => document.querySelectorAll(`[id="${id}"]`).length
      const textOf = (element) => (element ? element.textContent : null)
      const idOf = (element) => (element ? element.id : null)
      const answer = document.querySelector('.wiki-answer')
      const field = document.querySelector('.composer textarea')
      const entry = document.querySelector('.open-in-editor')
      const described = document.getElementById(
        entry.querySelector('a').getAttribute('aria-describedby'),
      )
      const status = document.querySelector('[data-codebook-update-status]')
      const helpTitle = document.getElementById(
        document
          .querySelector('dialog.shortcut-dialog')
          .getAttribute('aria-labelledby'),
      )
      return {
        idCounts: Object.fromEntries(readerIds.map((id) => [id, countOf(id)])),
        headingIds: [...document.querySelectorAll('.wiki-article h2')].map(
          (heading) => heading.id,
        ),
        outlineAddresses: [...document.querySelectorAll('.outline a')].map(
          (link) => link.getAttribute('href'),
        ),
        isAnswerShown: answer.getClientRects().length > 0,
        answerStart: answer.textContent.slice(0, 16),
        // The label that names the field, or the words the reader gave the field itself.
        fieldLabel: field.labels.length
          ? field.labels[0].textContent
          : field.getAttribute('aria-label'),
        // The id the reader gives the entry's target is the id of what describes the entry's link, an element of the entry itself.
        entryTargetId: idOf(described),
        entryDescription: textOf(described),
        isEntryDescribedByItsTarget:
          described !== null && described.parentElement === entry,
        statusRegionId: status.id,
        statusRegionIdCount: countOf(status.id),
        helpTitle: textOf(helpTitle),
        address: location.pathname.split('/').at(-1) + location.search,
      }
    }, options.readerIds)
    await page.screenshot({
      path: `${options.output}/wiki-${pagePath.split('/').at(-1).replace('.html', '')}.png`,
    })
    return { afterTheOutlineEntry, themeAfterTheButton, ...read }
  }
  /** The checks both pages with the reader's ids share: the outline entry leads to its heading, the theme button, the question form and the rail entry are the reader's own and work. @example readerChecks(used).isAnswerShown // => true */
  const readerChecks = (used) => ({
    doesOutlineEntryLeadToAHeading:
      used.afterTheOutlineEntry.targetTag === 'H2',
    doesOutlineEntryLeadToItsHeading:
      used.afterTheOutlineEntry.targetText === 'Section qa-form',
    doesThemeButtonSwitchTheTheme: used.themeAfterTheButton === 'dark',
    isAnswerShown: used.isAnswerShown,
    isAnswerTheReaders: used.answerStart === 'Step 1: one part',
    isQuestionFieldLabelled: used.fieldLabel === 'Ask about this repository',
    isEntryDescribedByItsTarget: used.isEntryDescribedByItsTarget,
    doesEntryDescriptionNameTheSource: used.entryDescription === 'src/a.ts:1',
    isStatusRegionIdOnce: used.statusRegionIdCount === 1,
  })
  const usePageWithReaderIds = async () => {
    // Arrange: a page of the sample Wiki whose nine headings were authored with the reader's own ids, as this publisher printed it. Act: an outline entry, the theme button and a question are used as a learner uses them.
    const used = await useReaderOn(options.readerIdsPage)
    // Assert
    record(
      'on a page whose headings were authored with the reader’s own ids every such id stands once in the served page, the headings, their outline entries and the links to them carry page- before the id, and the outline, the theme button, the question form with its label and its answer, the rail entry and the keyboard help work',
      used,
      {
        ...readerChecks(used),
        doesEveryReaderIdStandOnce: Object.values(used.idCounts).every(
          (count) => count === 1,
        ),
        areHeadingsRenamed:
          JSON.stringify(used.headingIds) ===
          JSON.stringify(options.readerIds.map((id) => `page-${id}`)),
        doOutlineEntriesNameTheRenamedIds:
          JSON.stringify(used.outlineAddresses) ===
          JSON.stringify(options.readerIds.map((id) => `#page-${id}`)),
        doesOutlineEntryNameTheRenamedId:
          used.afterTheOutlineEntry.fragment === '#page-qa-form',
        doesStatusRegionKeepItsId:
          used.statusRegionId === 'codebook-update-status',
        doesEntryTargetKeepItsId: used.entryTargetId === 'codebook-open-target',
        isKeyboardHelpNamedByItsOwnTitle:
          used.helpTitle === 'Keyboard shortcuts',
        doesQuestionStayOnThePage: used.address === 'reader-ids.html',
      },
    )
  }
  const usePagePublishedWithReaderIdsTwice = async () => {
    // Arrange: the same page as a publisher before this build printed it: each of the reader's ids also on a heading, and the rail's entry as its link alone. Act: the same use.
    const used = await useReaderOn(options.readerIdsPagePublishedBefore)
    // Assert: the reader finds its own elements all the same. The keyboard help's heading takes a free id too, so its dialog is named by its own title and not by the heading of the article that carries `shortcut-title`.
    record(
      'a page published with the reader’s ids also on its headings is served without an error and the reader still finds its own elements: the outline entry reaches its heading, the theme button works, a question is answered on the page and its answer shows, the question field is labelled, the status region and the rail entry’s target get ids of their own, and the keyboard help is named by its own title',
      used,
      {
        ...readerChecks(used),
        doesPageCarryTheFormsIdTwice: used.idCounts['qa-form'] === 2,
        doesStatusRegionTakeAFreeId:
          used.statusRegionId === 'codebook-update-status-2',
        doesEntryTargetTakeAFreeId:
          used.entryTargetId === 'codebook-open-target-2',
        isKeyboardHelpNamedByItsOwnTitle:
          used.helpTitle === 'Keyboard shortcuts',
        doesQuestionStayOnThePage:
          used.address === 'reader-ids-published-before.html',
      },
    )
  }
  const usePageWithContentScript = async () => {
    // Arrange: a chapter whose content carries an image with an event attribute and a javascript: link, as a Wiki published before the publisher refused them; the image fails to load.
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(`${options.url}${options.pageWithContentScript}`)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-codebook-freshness]').textContent ===
          'Source changed · Update available' &&
        document.querySelector('.wiki-article img').complete,
    )
    // Act: the link is followed and the theme button pressed, as a learner does.
    await page.click('#content-script-link')
    await page.click('button#theme-toggle')
    const used = await page.evaluate(() => ({
      contentScriptRuns: window.contentScriptRuns ?? [],
      theme: document.documentElement.dataset.theme ?? null,
      status: document.querySelector('[data-codebook-status]').textContent,
      address: location.pathname.split('/').at(-1),
    }))
    await page.click('button#theme-toggle')
    // Assert
    record(
      'a page whose content carries an event attribute and a javascript: link, as a Wiki published before the publisher refused them, runs neither under the reader, while the shell’s theme button and the reader’s own script work',
      used,
      {
        doesNoContentScriptRun: used.contentScriptRuns.length === 0,
        doesThemeButtonSwitchTheTheme: used.theme === 'dark',
        isReaderScriptConnected:
          used.status === '● Connected to Codebook reader',
        doesPageStay: used.address === 'chapter-1.html',
      },
    )
  }
  const usePageWithPlantedScript = async () => {
    // Arrange: a chapter in the shell of 0.2.29.0, whose file got a script written straight into it after the publish.
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(`${options.url}${options.pageWithPlantedScript}`)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-codebook-freshness]').textContent ===
        'Source changed · Update available',
    )
    // Act: the theme button of the shell of 0.2.29.0 is pressed, as a learner does.
    await page.click('button#theme-toggle')
    const used = await page.evaluate(() => ({
      contentScriptRuns: window.contentScriptRuns ?? [],
      theme: document.documentElement.dataset.theme ?? null,
      status: document.querySelector('[data-codebook-status]').textContent,
      address: location.pathname.split('/').at(-1),
    }))
    await page.click('button#theme-toggle')
    // Assert
    record(
      'a script written straight into a page file of the Wiki folder does not run under the reader, while the script of the shell of 0.2.29.0 that page carries (its theme button) and the reader’s own script run',
      used,
      {
        doesNoPlantedScriptRun: used.contentScriptRuns.length === 0,
        doesThemeButtonSwitchTheTheme: used.theme === 'dark',
        isReaderScriptConnected:
          used.status === '● Connected to Codebook reader',
        doesPageStay: used.address === 'chapter-2.html',
      },
    )
  }
  const usePagesPointingAtAPlantedScriptFile = async () => {
    await page.setViewportSize({ width: 1200, height: 720 })
    const used = {}
    for (const [kind, path] of Object.entries(
      options.pagesPointingAtThePlantedFile,
    )) {
      // Arrange: a chapter that points at a script file written into the Wiki folder; the page with its tag left open has no reader's script to wait for.
      await page.goto(`${options.url}${path}`)
      if (kind === 'withScriptTag')
        await page.waitForFunction(
          () =>
            document.querySelector('[data-codebook-freshness]').textContent ===
            'Source changed · Update available',
        )
      // Act: the theme button is pressed, as a learner does.
      await page.click('button#theme-toggle')
      used[kind] = await page.evaluate(() => ({
        contentScriptRuns: window.contentScriptRuns ?? [],
        theme: document.documentElement.dataset.theme ?? null,
        status: document.querySelector('[data-codebook-status]').textContent,
      }))
      await page.click('button#theme-toggle')
    }
    // Assert
    record(
      'a script file written into the Wiki folder and named by its manifest runs under the reader neither from a script tag of a page nor from one a page leaves open before the reader’s own, while the shell’s theme button works on both pages and the reader’s own script on the first',
      used,
      {
        doesNoPlantedFileRunFromItsTag:
          used.withScriptTag.contentScriptRuns.length === 0,
        doesNoPlantedFileRunFromATagLeftOpen:
          used.withScriptTagLeftOpen.contentScriptRuns.length === 0,
        doesThemeButtonSwitchTheThemeOnBoth:
          used.withScriptTag.theme === 'dark' &&
          used.withScriptTagLeftOpen.theme === 'dark',
        isReaderScriptConnected:
          used.withScriptTag.status === '● Connected to Codebook reader',
      },
    )
  }
  const usePageWithForeignEditorLinks = async () => {
    // Arrange: a chapter whose file got links to a file and to another extension in the editor, a link of another editor's scheme and a refresh after the publish.
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(`${options.url}${options.pageWithForeignEditorLinks}`)
    // Act: past the second of the refresh, what the browser holds as the page's address, its links and the image's address, and the text of the three links; a page the refresh moved holds none of them.
    await page.waitForTimeout(options.refreshWaitMs)
    const used = await page.evaluate(() => {
      /** The property of the element a selector names; null on a page that holds no such element. */
      const propertyOf = (selector, property) =>
        document.querySelector(selector)?.[property] ?? null
      return {
        address: location.pathname.split('/').at(-1),
        links: [...document.links].map((link) => link.href),
        fileLinkText: propertyOf('#foreign-file-link', 'textContent'),
        extensionLinkText: propertyOf('#foreign-extension-link', 'textContent'),
        schemeLinkText: propertyOf('#foreign-scheme-link', 'textContent'),
        imageAddress: propertyOf('#foreign-image', 'currentSrc'),
        entryAddress: document
          .querySelector('.open-in-editor a')
          .getAttribute('href'),
      }
    })
    // Assert
    record(
      'a page whose file got links to a file and to another extension in the editor, a link of another editor’s scheme and a refresh to another page is served with the links’ text but without their links and without the refresh, and the rail entry still opens its source in the editor through Codebook',
      used,
      {
        hasNoLinkToAFileInTheEditor: !used.links.some((address) =>
          address.startsWith('vscode://file/'),
        ),
        hasNoLinkToAnotherExtension: !used.links.some((address) =>
          address.startsWith('cursor://other.extension/'),
        ),
        hasNoLinkOfAnotherEditorsScheme: !used.links.some((address) =>
          address.startsWith('vscode-insiders:'),
        ),
        doesImageLoadNothing: used.imageAddress === '',
        doLinksKeepTheirText:
          used.fileLinkText === 'The hosts file' &&
          used.extensionLinkText === 'Run the task' &&
          used.schemeLinkText === 'The hosts file in Insiders',
        doesPageStay: used.address === 'chapter-3.html',
        doesEntryOpenItsSource: used.entryAddress.startsWith(
          'vscode://laststance.codebook/source?',
        ),
      },
    )
  }
  const usePageWithEncodedRefusals = async () => {
    // Arrange: a chapter whose file got a refresh written with a reference, a frame with a page of its own, an svg animation of a link's address and an image of a network path.
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(`${options.url}${options.pageWithEncodedRefusals}`)
    // Act: once the frame has loaded and before the second of the refresh, the links of the frame's page, the address the animation gives the svg link and the image's address as the page holds it; past that second, the page's address.
    await page.waitForFunction(
      () =>
        document.querySelector('#srcdoc-frame').contentDocument?.readyState ===
        'complete',
    )
    const held = await page.evaluate(() => ({
      frameLinks: [
        ...document.querySelector('#srcdoc-frame').contentDocument.links,
      ].map((link) => link.href),
      animatedAddress: document.querySelector('#animated-link').href.animVal,
      imageAddress: document
        .querySelector('#network-image')
        .getAttribute('src'),
    }))
    await page.waitForTimeout(options.refreshWaitMs)
    const used = {
      ...held,
      address: await page.evaluate(() => location.pathname.split('/').at(-1)),
    }
    // Assert
    record(
      'a page whose file got a refresh written with a reference without its semicolon, a frame with a page of its own and an svg animation of a link’s address is served without the refresh, the frame’s page or the animated address',
      used,
      {
        doesPageStay: used.address === 'chapter-6.html',
        hasFrameNoLink: used.frameLinks.length === 0,
        isLinkNotAnimatedToAFile: used.animatedAddress === '#none',
        hasImageNoAddress: used.imageAddress === null,
      },
    )
  }
  const usePagesWithOtherHostReferences = async () => {
    await page.setViewportSize({ width: 1200, height: 720 })
    const used = {}
    for (const [place, address] of [
      [
        'servedThisShell',
        `${options.url}${options.pagesWithOtherHostReferences.thisShell}`,
      ],
      [
        'servedShellOf02290',
        `${options.url}${options.pagesWithOtherHostReferences.shellOf02290}`,
      ],
      ['thisShellFromDisk', options.otherHostReferencesFromDisk],
    ]) {
      // Arrange: the other host forgets what was fetched from it.
      await page.request.get(`${options.otherHost}/forget`)
      // Act: the page loads its own image, and a while later the other host says what the page fetched from it.
      await page.goto(address)
      await page.waitForFunction(
        () => document.querySelector('#own-image')?.complete === true,
      )
      await page.waitForTimeout(options.otherHostWaitMs)
      used[place] = {
        ownImageWidth: await page.evaluate(
          () => document.querySelector('#own-image').naturalWidth,
        ),
        fetchedFromOtherHost: await (
          await page.request.get(`${options.otherHost}/fetched`)
        ).json(),
      }
    }
    // Assert
    record(
      'a page of this build’s shell and one of 0.2.29.0’s whose files refer to images, a frame, a style sheet, a sound and a background of another host fetch none of them, served or opened from disk, while the Wiki’s own image loads',
      used,
      {
        doesOwnImageLoadEverywhere: Object.values(used).every(
          ({ ownImageWidth }) => ownImageWidth === 1,
        ),
        isNothingFetchedFromAnotherHost: Object.values(used).every(
          ({ fetchedFromOtherHost }) => fetchedFromOtherHost.length === 0,
        ),
      },
    )
  }
  const useAntigravityServedPage = async () => {
    // Arrange: the published overview and an authored-citation chapter served by an Antigravity IDE reader (`antigravity-ide`), proving right-rail accessibility, single-line fit without rail overflow at column (1200 px) and row (720 px) widths, and rebinding of right-rail, relevant-source, authored inline, update, and settings links to `antigravity-ide://`.
    const measureServedLayout = () =>
      page.evaluate(() => {
        const rail = document.querySelector('.right-rail')
        const entry = document.querySelector('p.open-in-editor')
        const entryLink = entry?.querySelector('a')
        const labelRange = document.createRange()
        if (entryLink?.firstChild) labelRange.selectNodeContents(entryLink)
        const labelRects = entryLink?.firstChild
          ? [...labelRange.getClientRects()]
          : []
        const updateLink = document.querySelector(
          'a[href*="laststance.codebook/update"]',
        )
        const settingsLink = document.querySelector(
          'a[href*="laststance.codebook/settings"]',
        )
        const relevantSourceLink = document.querySelector(
          '.source-files a[href*="laststance.codebook/source"]',
        )
        const authoredInlineLink = document.querySelector(
          '.wiki-article > p a[href*="laststance.codebook/source"]',
        )
        const allCodebookHrefs = [...document.links]
          .map((link) => link.getAttribute('href') ?? '')
          .filter((href) => href.includes('laststance.codebook/'))
        const nonAntigravityCodebookHrefs = allCodebookHrefs.filter(
          (href) =>
            !href
              .toLowerCase()
              .startsWith('antigravity-ide://laststance.codebook/'),
        )
        const railRect = rail?.getBoundingClientRect()
        const entryRect = entry?.getBoundingClientRect()
        const labelRight = labelRects.reduce(
          (max, rect) => Math.max(max, rect.right),
          0,
        )
        return {
          entryHref: entryLink?.getAttribute('href') ?? null,
          updateHref: updateLink?.getAttribute('href') ?? null,
          settingsHref: settingsLink?.getAttribute('href') ?? null,
          relevantSourceHref: relevantSourceLink?.getAttribute('href') ?? null,
          authoredInlineHref: authoredInlineLink?.getAttribute('href') ?? null,
          codebookLinkCount: allCodebookHrefs.length,
          nonAntigravityCodebookHrefs,
          labelLines: labelRects.length,
          doesRailAvoidHorizontalScroll: Boolean(
            rail &&
            rail.scrollWidth <= rail.clientWidth &&
            document.documentElement.scrollWidth <=
              document.documentElement.clientWidth,
          ),
          doesEntryAvoidHorizontalOverflow: Boolean(
            railRect &&
            entryRect &&
            entryRect.left >= railRect.left - 1 &&
            entryRect.right <= railRect.right + 1 &&
            labelRight <= entryRect.right + 1,
          ),
        }
      })
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(`${options.antigravityUrl}index.html`)
    const accessibility = await entryInAccessibilityTree()
    const overviewAt1200 = await measureServedLayout()
    await page.setViewportSize({ width: 720, height: 720 })
    const overviewAt720 = await measureServedLayout()
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(
      `${options.antigravityUrl}${options.packageManifestPages.asPublished}`,
    )
    const chapterWithInlineCitation = await measureServedLayout()
    // Assert
    const expectedTarget =
      'extension/src/runtimeSupport/utils/removeAbandonedProfiles.ts:95'
    record(
      'a published overview and chapter served by Antigravity IDE label the right-rail entry Open in Antigravity on one line without rail overflow in Chrome’s accessibility tree and bind right-rail, relevant-source, authored inline, update and settings links to antigravity-ide://laststance.codebook/',
      {
        accessibility,
        overviewAt1200,
        overviewAt720,
        chapterWithInlineCitation,
      },
      {
        isLink: accessibility.role === 'link',
        isNamedOpenInAntigravity: accessibility.name === 'Open in Antigravity',
        isDescribedByTheFileAndLineAsWritten:
          accessibility.description === expectedTarget,
        doesEntryGiveTheLabelAndTheFileAndLineAlone:
          JSON.stringify(accessibility.texts) ===
          JSON.stringify(['Open in Antigravity', expectedTarget]),
        doesLabelStayOnOneLineWithoutOverflowAt1200:
          overviewAt1200.labelLines === 1 &&
          overviewAt1200.doesRailAvoidHorizontalScroll &&
          overviewAt1200.doesEntryAvoidHorizontalOverflow,
        doesLabelStayOnOneLineWithoutOverflowAt720:
          overviewAt720.labelLines === 1 &&
          overviewAt720.doesRailAvoidHorizontalScroll &&
          overviewAt720.doesEntryAvoidHorizontalOverflow,
        doesEntryUseAntigravityScheme: Boolean(
          overviewAt1200.entryHref?.startsWith(
            'antigravity-ide://laststance.codebook/source?',
          ),
        ),
        doesUpdateUseAntigravityScheme: Boolean(
          overviewAt1200.updateHref?.startsWith(
            'antigravity-ide://laststance.codebook/update?',
          ),
        ),
        doesSettingsUseAntigravityScheme: Boolean(
          overviewAt1200.settingsHref?.startsWith(
            'antigravity-ide://laststance.codebook/settings?',
          ),
        ),
        doesRelevantSourceUseAntigravityScheme: Boolean(
          overviewAt1200.relevantSourceHref?.startsWith(
            'antigravity-ide://laststance.codebook/source?',
          ),
        ),
        doesAuthoredInlineCitationUseAntigravityScheme: Boolean(
          chapterWithInlineCitation.authoredInlineHref?.startsWith(
            'antigravity-ide://laststance.codebook/source?',
          ),
        ),
        areAllCodebookLinksBoundToAntigravity:
          overviewAt1200.codebookLinkCount > 0 &&
          overviewAt1200.nonAntigravityCodebookHrefs.length === 0 &&
          chapterWithInlineCitation.codebookLinkCount > 0 &&
          chapterWithInlineCitation.nonAntigravityCodebookHrefs.length === 0,
      },
    )
  }
  const useWikiPublishedFromCrlfShell = async () => {
    // Arrange: a Wiki the shipped publisher rendered from a reader shell with CRLF line endings, served by a reader of its own and opened from disk.
    await page.setViewportSize({ width: 1200, height: 720 })
    const used = {}
    for (const [place, address] of [
      ['served', options.crlfShellUrl],
      ['fromDisk', options.crlfShellFile],
    ]) {
      await page.goto(address)
      // Act: the theme button is pressed, as a learner does.
      await page.click('button#theme-toggle')
      used[place] = await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme ?? null,
        protocol: location.protocol,
      }))
    }
    // Assert
    record(
      'a page the publisher rendered from a reader shell with CRLF line endings, as a Windows checkout holds it, runs its theme button under the reader and opened from disk',
      used,
      {
        isServedByTheReader: used.served.protocol === 'http:',
        doesServedThemeButtonSwitchTheTheme: used.served.theme === 'dark',
        isOpenedFromDisk: used.fromDisk.protocol === 'file:',
        doesThemeButtonFromDiskSwitchTheTheme: used.fromDisk.theme === 'dark',
      },
    )
  }
  const useOfflinePageWithContentScript = async () => {
    // Arrange: the same chapter opened from disk, where no reader serves it and only the page's own policy holds; the image fails to load.
    await page.setViewportSize({ width: 1200, height: 720 })
    await page.goto(options.offlinePageWithContentScript)
    await page.waitForFunction(
      () => document.querySelector('.wiki-article img').complete,
    )
    // Act: the link is followed and the theme button pressed, as a learner does.
    await page.click('#content-script-link')
    await page.click('button#theme-toggle')
    const used = await page.evaluate(() => ({
      contentScriptRuns: window.contentScriptRuns ?? [],
      theme: document.documentElement.dataset.theme ?? null,
      status: document.querySelector('[data-codebook-status]').textContent,
      protocol: location.protocol,
      address: location.pathname.split('/').at(-1),
    }))
    // Assert
    record(
      'a page opened from disk whose content carries an event attribute and a javascript: link runs neither, while the shell’s theme button works and the page says it is an offline copy',
      used,
      {
        isOpenedFromDisk: used.protocol === 'file:',
        doesNoContentScriptRun: used.contentScriptRuns.length === 0,
        doesThemeButtonSwitchTheTheme: used.theme === 'dark',
        isOfflineCopy: used.status === 'Offline reader · connection help',
        doesPageStay: used.address === 'chapter-1.html',
      },
    )
  }
  /** Opens the page with figures and gives what the steps below read of it. @example await openFigures(1280) */
  const openFigures = (width) => openWiki(width, 800, options.figuresPage)
  /** Reads a figure as it stands: what is lit, what its live line says and which control has the focus. @example await figureState('decision-table') */
  const figureState = (kind) =>
    page.evaluate((name) => {
      const figure = document.querySelector(`figure[data-explainer=${name}]`)
      const textOf = (element) =>
        element ? element.textContent.replace(/\s+/g, ' ').trim() : null
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      return {
        litLines: [...figure.querySelectorAll('.xp-line.xp-lit')]
          .filter(isShown)
          .map((line) => Number(line.dataset.line)),
        litRow: textOf(figure.querySelector('tr.xp-lit a')),
        litStep: textOf(figure.querySelector('.xp-step.xp-lit .xp-words')),
        shownPlace: [...figure.querySelectorAll('.xp-panel .xp-at a')]
          .filter(isShown)
          .map(textOf)
          .join(),
        said: textOf(figure.querySelector('[data-said]')),
        focused: textOf(document.activeElement),
      }
    }, kind)
  /** Reads what never may differ between two ways of operating a figure or two motion settings. @example await motionOf() */
  const motionOf = () =>
    page.evaluate(() => ({
      running: document.getAnimations().length,
      transitions: [
        ...document.querySelectorAll('figure[data-explainer] *'),
      ].filter(
        (element) =>
          getComputedStyle(element).transitionDuration !== '0s' ||
          getComputedStyle(element).animationName !== 'none',
      ).length,
    }))
  /** What the working examples of the pinned Explainer Pattern page light for the same presses: the row of a table by its two answers, the lines of a tour's steps, the first step of a pressed file and the lines of the callouts. */
  const EXAMPLE = {
    rows: {
      'yes yes': 'auth.config.ts:12',
      'yes no': 'auth.config.ts:13',
      'no yes': 'auth.config.ts:15',
      'no no': 'auth.config.ts:17',
    },
    steps: [
      'app/ui/search.tsx:29',
      'app/ui/search.tsx:10',
      'app/ui/search.tsx:18',
      'app/dashboard/invoices/page.tsx:25',
      'app/dashboard/invoices/page.tsx:36',
      'app/ui/invoices/table.tsx:15',
      'app/lib/data.ts:129',
      'app/lib/data.ts:154',
    ],
    files: {
      'app/ui/search.tsx': 'app/ui/search.tsx:29',
      'app/dashboard/invoices/page.tsx': 'app/dashboard/invoices/page.tsx:25',
      'app/ui/invoices/table.tsx': 'app/ui/invoices/table.tsx:15',
      'app/lib/data.ts': 'app/lib/data.ts:129',
    },
    callouts: [11, 12, 16, 18, 19],
  }
  /** Reads the text of every element a selector finds. @example await textsOf('button.xp-file') // => ['app/ui/search.tsx', …] */
  const textsOf = (selector) =>
    page.evaluate(
      (found) =>
        [...document.querySelectorAll(found)].map(
          (element) => element.textContent,
        ),
      selector,
    )
  /** Presses a control of a figure with the pointer or, once it has the focus, with a key. @example await press('[data-move="1"]', 'Enter') */
  const press = async (selector, key) => {
    // Forced, because the browser CLI holds a control with aria-disabled back, and a learner's press at the end of a tour is one of the cases.
    if (!key) return page.click(selector, { force: true })
    await page.focus(selector)
    await page.keyboard.press(key)
  }
  /** Operates the three figures from their first state and gives what each press lit. @example await operateFigures('Enter') */
  const operateFigures = async (key) => {
    const table = 'figure[data-explainer=decision-table]'
    const tour = 'figure[data-explainer=code-step-tour]'
    const notes = 'figure[data-explainer=numbered-callouts]'
    const seen = {
      rows: {},
      steps: [],
      files: {},
      chosenSteps: [],
      callouts: [],
    }
    const readRow = async () => {
      const answers = (
        await textsOf(`${table} button[data-condition] > :last-child`)
      ).join(' ')
      seen.rows[answers] = (await figureState('decision-table')).litRow
    }
    // Two conditions: each combination once, back to the first.
    await readRow()
    for (const condition of [1, 0, 1, 0]) {
      await press(`${table} button[data-condition="${condition}"]`, key)
      await readRow()
    }
    seen.saidRow = (await figureState('decision-table')).said
    // Next to the last step, and once more past it.
    seen.steps.push((await figureState('code-step-tour')).shownPlace)
    for (let step = 1; step < 8; step += 1) {
      await press(`${tour} [data-move="1"]`, key)
      seen.steps.push((await figureState('code-step-tour')).shownPlace)
    }
    await press(`${tour} [data-move="1"]`, key)
    seen.pastTheEnd = await figureState('code-step-tour')
    await press(`${tour} [data-move="-1"]`, key)
    seen.back = await figureState('code-step-tour')
    // Each file, then the fourth step.
    const files = await textsOf(`${tour} button.xp-file`)
    for (const [index, file] of files.entries()) {
      await press(`${tour} ol > li:nth-child(${index + 1}) > .xp-file`, key)
      seen.files[file] = (await figureState('code-step-tour')).shownPlace
    }
    await press(`${tour} [data-step="3"] button`, key)
    seen.chosenStep = await figureState('code-step-tour')
    for (let index = 0; index < 5; index += 1) {
      await press(`${notes} li:nth-child(${index + 1}) button`, key)
      seen.callouts.push(...(await figureState('numbered-callouts')).litLines)
    }
    seen.lastCallout = await figureState('numbered-callouts')
    // A second press puts the line out.
    await press(`${notes} li:nth-child(5) button`, key)
    seen.unlit = await figureState('numbered-callouts')
    return seen
  }
  /** What operating the figures has to show, whatever pressed them. @example figureChecks(await operateFigures()).doesEachCaseLightItsRow // => true */
  const figureChecks = (seen) => ({
    doesEachCaseLightItsRow:
      JSON.stringify(Object.entries(seen.rows).sort()) ===
      JSON.stringify(Object.entries(EXAMPLE.rows).sort()),
    isTheRowSaid: seen.saidRow === 'The page opens.',
    doesNextWalkEveryStep:
      JSON.stringify(seen.steps) === JSON.stringify(EXAMPLE.steps),
    doesTheEndStay:
      seen.pastTheEnd.shownPlace === EXAMPLE.steps.at(-1) &&
      seen.pastTheEnd.said ===
        'Step 8 of 8: returns the rows, fetchFilteredInvoices to InvoicesTable',
    doesBackGoBack: seen.back.shownPlace === EXAMPLE.steps.at(-2),
    doesAFileOpenItsFirstStep:
      JSON.stringify(seen.files) === JSON.stringify(EXAMPLE.files),
    doesAStepOpen:
      seen.chosenStep.shownPlace === EXAMPLE.steps[3] &&
      JSON.stringify(seen.chosenStep.litLines) === '[25]' &&
      seen.chosenStep.litStep === '4 asks for the page count :25',
    doesEachReasonLightItsLine:
      JSON.stringify(seen.callouts) === JSON.stringify(EXAMPLE.callouts),
    isTheLineSaid: seen.lastCallout.said === 'Line 19 is lit.',
    doesASecondPressPutTheLineOut:
      seen.unlit.litLines.length === 0 && seen.unlit.said === 'No line is lit.',
  })
  const operateFiguresWithThePointer = async () => {
    // Arrange
    await openFigures(1280)
    const atRest = {
      table: await figureState('decision-table'),
      tour: await figureState('code-step-tour'),
      callouts: await figureState('numbered-callouts'),
    }
    await page.waitForTimeout(options.figureRestMs)
    const later = await figureState('code-step-tour')
    // Act
    const seen = await operateFigures()
    const motion = await motionOf()
    // Assert
    record(
      'the pointer operates a Decision Table, a Code Step Tour and Numbered Callouts as the working examples of the Explainer Pattern page do: each case lights its row, Next, Back, a file and a step show their lines, and each reason lights its line, while nothing moves or starts by itself',
      { atRest, seen, motion },
      {
        ...figureChecks(seen),
        isTheFirstCaseLit: atRest.table.litRow === 'auth.config.ts:12',
        isTheFirstStepShown: atRest.tour.shownPlace === EXAMPLE.steps[0],
        isNoCalloutLit: atRest.callouts.litLines.length === 0,
        isNothingSaidBeforeAPress:
          atRest.table.said === '' && atRest.tour.said === '',
        doesNothingStartByItself:
          JSON.stringify(later) === JSON.stringify(atRest.tour),
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const operateFiguresWithTheKeyboard = async () => {
    // Arrange: motion is reduced, as a learner may have set it.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openFigures(1280)
    // Act: the order of the tab stops, then the same operations by Enter and by Space.
    await page.focus('.source-files summary')
    const stops = []
    for (let stop = 0; stop < 60; stop += 1) {
      await page.keyboard.press('Tab')
      const reached = await page.evaluate(() => {
        const element = document.activeElement
        const figure = element.closest('figure[data-explainer]')
        const style = getComputedStyle(element)
        return figure
          ? {
              kind: figure.dataset.explainer,
              name: element.textContent.replace(/\s+/g, ' ').trim(),
              hasRing:
                style.outlineStyle === 'solid' && style.outlineWidth === '2px',
            }
          : null
      })
      if (reached) stops.push(reached)
    }
    const namesOf = (kind) =>
      stops.filter((stop) => stop.kind === kind).map((stop) => stop.name)
    const byEnter = await operateFigures('Enter')
    await openFigures(1280)
    const bySpace = await operateFigures('Space')
    const motion = await motionOf()
    await page.emulateMedia({ reducedMotion: null })
    // Assert
    record(
      'the keyboard operates the three figures by Enter and by Space with reduced motion as the pointer does, reaches their controls and links in reading order with a visible focus ring, and keeps the focus on the pressed control, also at the end of a tour',
      { stops, byEnter, bySpace, motion },
      {
        ...figureChecks(byEnter),
        doesSpaceDoTheSame:
          Object.values(figureChecks(bySpace)).every(Boolean) &&
          JSON.stringify(bySpace.rows) === JSON.stringify(byEnter.rows) &&
          JSON.stringify(bySpace.steps) === JSON.stringify(byEnter.steps) &&
          JSON.stringify(bySpace.files) === JSON.stringify(byEnter.files) &&
          JSON.stringify(bySpace.callouts) === JSON.stringify(byEnter.callouts),
        isTheTableInOrder:
          namesOf('decision-table').join(' | ') ===
          'auth.config.ts:10 | auth.config.ts:9 | Page under /dashboard: yes | Signed in: yes | auth.config.ts:12 | auth.config.ts:13 | auth.config.ts:15 | auth.config.ts:17',
        isTheTourInOrder:
          namesOf('code-step-tour').join(' | ') ===
          'User | Search | Page | InvoicesTable | fetchFilteredInvoices | PostgreSQL | app/ui/search.tsx | 1 types a letter :29 User to Search | 2 waits 300 ms :10 in Search | 3 changes the URL :18 Search to Page | app/dashboard/invoices/page.tsx | 4 asks for the page count :25 Page to fetchFilteredInvoices | 5 passes query :36 Page to InvoicesTable | app/ui/invoices/table.tsx | 6 asks for six rows :15 InvoicesTable to fetchFilteredInvoices | app/lib/data.ts | 7 SELECT :129 fetchFilteredInvoices to PostgreSQL | 8 returns the rows :154 fetchFilteredInvoices to InvoicesTable | Back | Next | app/ui/search.tsx:29',
        areTheCalloutsInOrder:
          namesOf('numbered-callouts').length === 11 &&
          namesOf('numbered-callouts')[1] === '1 Copies the current URL.' &&
          namesOf('numbered-callouts')[2] === 'line 11',
        hasEveryStopARing: stops.every((stop) => stop.hasRing),
        doesTheFocusStayAtTheEnd: byEnter.pastTheEnd.focused === 'Next',
        doesTheFocusStayOnAStep:
          byEnter.chosenStep.focused ===
          '4 asks for the page count :25 Page to fetchFilteredInvoices',
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const readFiguresWithoutTheirScript = async () => {
    // Arrange: a reader that does not know the figures' script, as an older Codebook: its policy lacks that hash and keeps the shell's.
    const refusals = []
    const note = (message) => {
      if (/Content Security Policy/.test(message.text()))
        refusals.push(message.text())
    }
    page.on('console', note)
    const address = `${options.url}${options.figuresPage}`
    await page.route(address, async (route) => {
      const response = await route.fetch()
      const headers = response.headers()
      await route.fulfill({
        response,
        headers: {
          ...headers,
          'content-security-policy': headers['content-security-policy'].replace(
            ` 'sha256-${options.figureScriptHash}'`,
            '',
          ),
        },
      })
    })
    // Act
    await openFigures(1280)
    const shown = await page.evaluate(() => {
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      const all = (selector) => [
        ...document.querySelectorAll(`figure[data-explainer] ${selector}`),
      ]
      return {
        buttons: all('button').filter(isShown).length,
        rows: all('tr[data-when]').filter(isShown).length,
        steps: all('[data-step]').filter(isShown).length,
        codeLines: all('.xp-line').filter(isShown).length,
        reasons: all('.xp-notes li').filter(isShown).length,
        points: all('figcaption p').filter(isShown).length,
        stillSentences: all('.xp-still')
          .filter(isShown)
          .map((element) => element.textContent),
        links: all('a').filter(isShown).length,
      }
    })
    await page.click('button#theme-toggle')
    const theme = await page.evaluate(
      () => document.documentElement.dataset.theme,
    )
    await page.screenshot({ path: `${options.output}/figures-no-script.png` })
    await page.unroute(address)
    page.off('console', note)
    // Assert
    record(
      'a reader that does not know the script of the figures refuses it and still shows the first state of each: every case, every step, the code of the first step, every reason, every link and a sentence that says how to operate them, with no button that does nothing, while the theme button works',
      { shown, theme, refusals },
      {
        isTheScriptRefused: refusals.length === 1,
        isNoDeadButton: shown.buttons === 0,
        isEveryCaseShown: shown.rows === 4,
        isEveryStepShown: shown.steps === 8,
        // Five lines around the first step's line and the ten lines of the callouts.
        isTheFirstCodeShown: shown.codeLines === 15,
        isEveryReasonShown: shown.reasons === 5,
        isEveryAnswerShown: shown.points === 3,
        doesEachFigureSayHow:
          shown.stillSentences.length === 3 &&
          shown.stillSentences.every(
            (sentence) =>
              sentence ===
              'To operate this figure, open this Wiki with the newest Codebook.',
          ),
        isEveryLinkShown: shown.links === 19,
        doesThemeButtonWork: theme === 'dark',
      },
    )
  }
  const startFiguresBesideABrokenOne = async () => {
    // Arrange: the served page with the words of a button taken out of the table, which is the first figure of the page, then with a part taken out of the tour.
    const address = `${options.url}${options.figuresPage}`
    const breaks = {
      'decision-table': [
        '<button type="button" data-condition="0"><span class="sr-only">Page under /dashboard: </span><span>yes</span></button>',
        '<button type="button" data-condition="0"></button>',
      ],
      'code-step-tour': [
        '<span class="sr-only"> in Search</span>',
        '<i> in Search</i>',
      ],
    }
    const seen = {}
    for (const [broken, [whole, part]] of Object.entries(breaks)) {
      await page.route(address, async (route) => {
        const response = await route.fetch()
        const body = await response.text()
        await route.fulfill({ response, body: body.replace(whole, part) })
      })
      // Act
      await openFigures(1280)
      seen[broken] = await page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll('figure[data-explainer]')].map(
            (figure) => [
              figure.dataset.explainer,
              {
                isLive: 'live' in figure.dataset,
                shownButtons: [...figure.querySelectorAll('button')].filter(
                  (button) => button.checkVisibility(),
                ).length,
              },
            ],
          ),
        ),
      )
      await page.unroute(address)
    }
    // Assert
    record(
      'a figure whose printed parts are not whole, as a hand-edited page may hold it, stays as printed without its controls, and the two figures beside it still start',
      { seen },
      {
        isOnlyTheTableStill:
          !seen['decision-table']['decision-table'].isLive &&
          seen['decision-table']['decision-table'].shownButtons === 0 &&
          seen['decision-table']['code-step-tour'].isLive &&
          seen['decision-table']['numbered-callouts'].isLive,
        isOnlyTheTourStill:
          !seen['code-step-tour']['code-step-tour'].isLive &&
          seen['code-step-tour']['code-step-tour'].shownButtons === 0 &&
          seen['code-step-tour']['decision-table'].isLive &&
          seen['code-step-tour']['numbered-callouts'].isLive,
      },
    )
  }
  const layOutFigures = async () => {
    const measured = {}
    // Act: the widths of the product's desktop baseline and the narrowest reader with three columns, in both themes, each figure in a later state than its first.
    for (const width of [1600, 1280, 720])
      for (const theme of ['light', 'dark']) {
        await openFigures(width)
        if (theme === 'dark') await page.click('button#theme-toggle')
        await page.click('figure button[data-condition="1"]')
        await page.click('figure [data-step="5"] button')
        await page.click('figure .xp-notes li:nth-child(4) button')
        measured[`${width} ${theme}`] = await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const right =
            article.getBoundingClientRect().left + article.clientWidth
          const contrastOf = (element, over, part) => {
            const channels = (colour) => {
              const context = document.createElement('canvas').getContext('2d')
              context.fillStyle = colour
              context.fillRect(0, 0, 1, 1)
              return [...context.getImageData(0, 0, 1, 1).data]
            }
            const luminance = ([red, green, blue]) =>
              [red, green, blue]
                .map((value) => value / 255)
                .map((value) =>
                  value <= 0.04045
                    ? value / 12.92
                    : ((value + 0.055) / 1.055) ** 2.4,
                )
                .reduce(
                  (sum, value, index) =>
                    sum + value * [0.2126, 0.7152, 0.0722][index],
                  0,
                )
            // The lit tint is part transparent: it is laid over the page's own colour first.
            const page = document.createElement('canvas').getContext('2d')
            for (const colour of over) {
              page.fillStyle = colour
              page.fillRect(0, 0, 1, 1)
            }
            const [one, other] = [
              luminance(channels(getComputedStyle(element, part).color)),
              luminance([...page.getImageData(0, 0, 1, 1).data]),
            ]
            return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
          }
          const ground = getComputedStyle(document.body).backgroundColor
          const lit = document.querySelector('.xp-step.xp-lit')
          const row = document.querySelector('tr.xp-lit td')
          return {
            articleOverflowPx: article.scrollWidth - article.clientWidth,
            figuresPastTheArticle: [
              ...document.querySelectorAll('figure[data-explainer] *'),
            ].filter(
              (element) =>
                element.checkVisibility({ visibilityProperty: true }) &&
                !element.closest('.xp-scroll') &&
                element.getBoundingClientRect().right > right + 1,
            ).length,
            litStepContrast: contrastOf(lit.querySelector('.xp-words > span'), [
              ground,
              getComputedStyle(lit).backgroundColor,
            ]),
            litRowContrast: contrastOf(row, [
              ground,
              getComputedStyle(row.parentElement).backgroundColor,
            ]),
            aheadContrast: contrastOf(
              document.querySelector('.xp-ahead .xp-words > span'),
              [ground],
            ),
            // The number of a line is drawn before it, on the colour of the code and the tint of a lit line.
            lineNumberContrast: Math.min(
              ...[...document.querySelectorAll('figure .xp-line')]
                .filter((line) =>
                  line.checkVisibility({ visibilityProperty: true }),
                )
                .map((line) =>
                  contrastOf(
                    line,
                    [
                      ground,
                      getComputedStyle(line.closest('pre')).backgroundColor,
                      getComputedStyle(line).backgroundColor,
                    ],
                    '::before',
                  ),
                ),
            ),
          }
        })
        await page.evaluate(() =>
          document
            .querySelector('figure[data-explainer=code-step-tour]')
            .scrollIntoView(),
        )
        await page.screenshot({
          path: `${options.output}/figures-${width}-${theme}.png`,
        })
      }
    const layouts = Object.values(measured)
    // Assert
    record(
      'the three figures keep inside the article at 1600, 1280 and 720 px in the light and the dark theme, and the words of a lit row, a lit step and a step still ahead and the number of every code line keep a contrast of at least 4.5',
      measured,
      {
        doesNothingOverflow: layouts.every(
          (layout) =>
            layout.articleOverflowPx <= 0 && layout.figuresPastTheArticle === 0,
        ),
        isEveryWordReadable: layouts.every(
          (layout) =>
            Math.min(
              layout.litStepContrast,
              layout.litRowContrast,
              layout.aheadContrast,
              layout.lineNumberContrast,
            ) >= 4.5,
        ),
      },
    )
  }
  const layOutDrawings = async () => {
    const measured = {}
    // Act: the narrowest ordinary desktop window, in which a third column stood outside the article, and a wide one.
    for (const width of [1300, 1600])
      for (const theme of ['light', 'dark']) {
        await openWiki(width, 850, options.diagramsPage)
        if (theme === 'dark') await page.click('button#theme-toggle')
        measured[`${width} ${theme}`] = await page.evaluate(() => {
          /** Where a drawing's box lies in the window, 1 px smaller on each side, so a shared edge covers nothing. */
          const insideOf = (element) => {
            const { left, right, top, bottom } = element.getBoundingClientRect()
            return {
              left: left + 1,
              right: right - 1,
              top: top + 1,
              bottom: bottom - 1,
            }
          }
          const holds = (box, { x, y }) =>
            x > box.left && x < box.right && y > box.top && y < box.bottom
          return [...document.querySelectorAll('.codebook-diagram')].map(
            (figure) => {
              const canvas = figure.querySelector('.diagram-canvas')
              const nodes = [...figure.querySelectorAll('[data-node-id]')]
              const arrows = [...figure.querySelectorAll('[data-edge-id]')]
              const passedNodesOf = (arrow) => {
                const path = arrow.querySelector('path')
                const matrix = path.getScreenCTM()
                const points = Array.from({ length: 49 }, (_unused, index) =>
                  path
                    .getPointAtLength(
                      (path.getTotalLength() * (index + 1)) / 50,
                    )
                    .matrixTransform(matrix),
                )
                return nodes.filter(
                  (node) =>
                    node.dataset.nodeId !== arrow.dataset.from &&
                    node.dataset.nodeId !== arrow.dataset.to &&
                    points.some((point) =>
                      holds(insideOf(node.querySelector('rect')), point),
                    ),
                ).length
              }
              const isTextInItsBox = (group) => {
                const box = group.querySelector('rect').getBoundingClientRect()
                const text = group.querySelector('text').getBoundingClientRect()
                return text.left >= box.left && text.right <= box.right
              }
              return {
                id: figure.id,
                hiddenPx: canvas.scrollWidth - canvas.clientWidth,
                nodesBehindArrows: arrows.reduce(
                  (sum, arrow) => sum + passedNodesOf(arrow),
                  0,
                ),
                textsWiderThanTheirBox: [...nodes, ...arrows].filter(
                  (group) => !isTextInItsBox(group),
                ).length,
                fontSizes: [
                  ...new Set(
                    [...figure.querySelectorAll('text')].map(
                      (text) => getComputedStyle(text).fontSize,
                    ),
                  ),
                ].join(),
                caption: figure.querySelector('figcaption').innerHTML,
              }
            },
          )
        })
        await page.screenshot({
          path: `${options.output}/drawings-${width}-${theme}.png`,
          fullPage: false,
        })
      }
    const drawings = Object.values(measured).flat()
    // Assert
    record(
      'a flow of three columns, a flow whose own grid leads an arrow behind a node and a sequence of four parts stand whole in the article at 1300 and 1600 px in the light and the dark theme: nothing scrolls sideways, no arrow passes behind a node it neither leaves nor reaches, the words stay inside their boxes at 13 px, and code a chat marked with backticks is shown as code',
      { measured, heading: await page.innerHTML('#drawings') },
      {
        areAllDrawn: drawings.length === 12,
        doesNothingScroll: drawings.every(({ hiddenPx }) => hiddenPx <= 0),
        isNoArrowHidden: drawings.every(
          ({ nodesBehindArrows }) => nodesBehindArrows === 0,
        ),
        areWordsInTheirBoxes: drawings.every(
          ({ textsWiderThanTheirBox, fontSizes }) =>
            textsWiderThanTheirBox === 0 && fontSizes === '13px',
        ),
        isCodeShownAsCode:
          drawings.every(
            ({ caption }) => caption === 'Only <code>value</code> decides.',
          ) &&
          (await page.innerHTML('#drawings')) ===
            'What <code>value</code> decides',
      },
    )
  }
  /** Opens the page with the small models and gives what the steps below read of it. @example await openModels(1280) */
  const openModels = (width) => openWiki(width, 800, options.modelsPage)
  /** Reads a small model as it stands: its label, its sentence, its note, its inputs, its cases, its bars and which control has the focus. @example (await modelState('live-figure')).said */
  const modelState = (kind) =>
    page.evaluate((name) => {
      const figure = document.querySelector(`figure[data-explainer=${name}]`)
      const wordsOf = (selector) =>
        [...figure.querySelectorAll(selector)].map(
          (element) => element.textContent,
        )
      const focused = document.activeElement
      return {
        isLive: 'live' in figure.dataset,
        label: wordsOf('.xp-tag > span').join(),
        said: wordsOf('.xp-say').join(),
        note: wordsOf('.xp-note').join(),
        inputs: Object.fromEntries(
          [...figure.querySelectorAll('input')].map((input) => [
            input.dataset.input,
            Number(input.value),
          ]),
        ),
        run: wordsOf('[data-run]').join(),
        cases: wordsOf('.xp-case-name'),
        amounts: wordsOf('.xp-amount'),
        focused:
          focused === document.body
            ? null
            : (focused.dataset.input ?? focused.textContent),
      }
    }, kind)
  /** The letters of the Live Figure on the pinned Explainer Pattern page, by the moment they are typed at. */
  const TYPED_AT = [0, 130, 250, 430, 900, 1010, 1160]
  /** What each small model has to say for its inputs, calculated here as the pinned page's examples calculate it, and for the others by hand-written rules, so nothing of Codebook's own calculation is compared with itself. */
  const MODEL_RULES = {
    'live-figure': ({ wait }) => {
      const calls = TYPED_AT.filter(
        (time, index) =>
          index === TYPED_AT.length - 1 || TYPED_AT[index + 1] >= time + wait,
      ).length
      return `Seven letters make ${calls} ${calls === 1 ? 'call' : 'calls'} of replace(). The URL changes ${wait} ms after the last letter.`
    },
    'reactive-document': ({ base, factor, tries }) => {
      let total = 0
      for (let wait = 0; wait < tries - 1; wait += 1)
        total += base * factor ** wait
      const lead = 'When every try fails, a user waits'
      const seconds = `${lead} ${Number((total / 1000).toFixed(2))} s`
      if (total > 10_000) return `${seconds}: too long in front of a screen.`
      return total > 1000
        ? `${seconds}, so the page says that it tries again.`
        : `${lead} ${total} ms: no message needed.`
    },
    simulation: ({ now, arrive }) => {
      let waiting = 0
      let dropped = 0
      for (let second = 0; second <= now; second += 1) {
        waiting = Math.max(0, waiting - 2) + arrive
        dropped += Math.max(0, waiting - 10)
        waiting = Math.min(10, waiting)
      }
      return `After ${now} s, ${waiting} jobs wait and ${dropped} were dropped.`
    },
    'small-multiples': ({ pause }) =>
      `With ${pause} ms between two letters, every wait up to ${pause} ms sends all seven.`,
    'side-by-side-mechanism': ({ time }) =>
      `Both have the same time, ${time} ms, and the same seven letters.`,
  }
  /** Whether a small model says what its rule gives for the inputs it shows, below its label and without a note. @example isRight('live-figure', await modelState('live-figure')) // => true */
  const isRight = (kind, state) =>
    state.said === MODEL_RULES[kind](state.inputs) &&
    state.label === 'Small model, not real execution' &&
    state.note === ''
  /** Presses a slider of a small model with the pointer, at a share of its width. @example await pressSlider('live-figure', 'wait', 1) */
  const pressSlider = async (kind, id, share) => {
    const slider = `figure[data-explainer=${kind}] input[data-input=${id}]`
    await page.evaluate(
      (selector) =>
        document.querySelector(selector).scrollIntoView({ block: 'center' }),
      slider,
    )
    const box = await page.locator(slider).boundingBox()
    // The thumb's middle, 8 px inside each end, stands at the pressed place.
    await page.mouse.click(
      box.x + 8 + (box.width - 16) * share,
      box.y + box.height / 2,
    )
  }
  const operateModelsWithThePointer = async () => {
    // Arrange
    await openModels(1280)
    const kinds = Object.keys(MODEL_RULES)
    const statesNow = async () => {
      const states = {}
      for (const kind of kinds) states[kind] = await modelState(kind)
      return states
    }
    const atRest = await statesNow()
    await page.waitForTimeout(options.figureRestMs)
    const later = await statesNow()
    // Act: every slider at its right end, its left end and between them.
    const moved = {}
    for (const [kind, id] of [
      ['live-figure', 'wait'],
      ['simulation', 'arrive'],
      ['small-multiples', 'pause'],
      ['side-by-side-mechanism', 'time'],
    ]) {
      moved[kind] = []
      for (const share of [1, 0, 0.6]) {
        await pressSlider(kind, id, share)
        moved[kind].push(await modelState(kind))
      }
    }
    // The buttons in the sentence: the factor twice up, then the tries down to their end and once more.
    const inSentence = 'figure[data-explainer=reactive-document] button'
    const stepped = []
    for (const [id, by, times] of [
      ['factor', 1, 2],
      ['tries', -1, 4],
    ])
      for (let press = 0; press < times; press += 1) {
        await page.click(`${inSentence}[data-input=${id}][data-by="${by}"]`)
        stepped.push(await modelState('reactive-document'))
      }
    await page.click(`${inSentence}[data-reset]`)
    const reset = await modelState('reactive-document')
    // The clock: Run, then Pause, then Run from near the end until it stops by itself.
    const run = 'figure[data-explainer=simulation] button[data-run]'
    const timeIs = (least) =>
      page.waitForFunction(
        (time) =>
          Number(document.querySelector('input[data-input=now]').value) >= time,
        least,
      )
    await page.click(run)
    const started = await modelState('simulation')
    await timeIs(2)
    const running = await modelState('simulation')
    await page.click(run)
    const paused = await modelState('simulation')
    await page.waitForTimeout(options.figureRestMs)
    const stillPaused = await modelState('simulation')
    await pressSlider('simulation', 'now', 0.93)
    await page.click(run)
    await timeIs(30)
    await page.waitForTimeout(options.figureRestMs)
    const ended = await modelState('simulation')
    const motion = await motionOf()
    // Assert
    record(
      'the pointer operates the five small models: each slider, each button in a sentence and Reset give the sentence that the rule gives for the shown inputs, the figures of the cases follow, the clock of a Simulation runs only after Run and stops at Pause and at its end, and every model says all the time that it is not real execution',
      { atRest, moved, stepped, reset, running, paused, ended, motion },
      {
        isEveryFirstStateRight: kinds.every((kind) =>
          isRight(kind, atRest[kind]),
        ),
        isTheExampleOfThePinnedPage:
          atRest['live-figure'].said.includes(' 2 calls ') &&
          atRest['reactive-document'].said.includes(' 1.5 s,'),
        doesNothingStartByItself:
          JSON.stringify(later) === JSON.stringify(atRest),
        doesEachSliderGiveItsResult: Object.entries(moved).every(
          ([kind, states]) => states.every((state) => isRight(kind, state)),
        ),
        doesASliderReachItsEnds:
          moved['live-figure'][0].inputs.wait === 600 &&
          moved['live-figure'][1].inputs.wait === 0,
        doTheCasesFollow:
          JSON.stringify(moved['small-multiples'][0].cases) ===
            '["100 ms: 7 calls","150 ms: 7 calls","200 ms: 7 calls","300 ms: 1 call"]' &&
          JSON.stringify(moved['side-by-side-mechanism'][1].cases) ===
            '["Waits for a pause: 7 calls","Fixed pace: 7 calls"]',
        doesEachButtonGiveItsResult: stepped.every((state) =>
          isRight('reactive-document', state),
        ),
        doTheButtonsStep:
          stepped[1].inputs.factor === 4 && stepped.at(-1).inputs.tries === 2,
        doTheBarsFollow:
          JSON.stringify(stepped[1].amounts) ===
          '["100 ms","400 ms","1.6 s","6.4 s"]',
        doesResetGoBack:
          JSON.stringify(reset.inputs) ===
          JSON.stringify(atRest['reactive-document'].inputs),
        doesTheClockRun:
          started.run === 'Pause' &&
          running.run === 'Pause' &&
          running.inputs.now >= 2 &&
          isRight('simulation', running),
        doesPauseStopTheClock:
          paused.run === 'Run' &&
          stillPaused.inputs.now === paused.inputs.now &&
          isRight('simulation', stillPaused),
        doesTheClockStopAtItsEnd:
          ended.run === 'Run' &&
          ended.inputs.now === 30 &&
          isRight('simulation', ended),
        doesNothingMove: motion.running === 0 && motion.transitions === 0,
      },
    )
  }
  const operateModelsWithTheKeyboard = async () => {
    // Arrange: motion is reduced, as a learner may have set it.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openModels(1280)
    // Act: the order of the tab stops.
    await page.focus('.source-files summary')
    const stops = []
    for (let stop = 0; stop < 40; stop += 1) {
      await page.keyboard.press('Tab')
      const reached = await page.evaluate(() => {
        const element = document.activeElement
        const figure = element.closest('figure[data-explainer]')
        const style = getComputedStyle(element)
        return figure
          ? {
              kind: figure.dataset.explainer,
              name:
                element.ariaLabel ??
                element.labels?.[0]?.textContent ??
                element.textContent,
              hasRing:
                style.outlineStyle === 'solid' && style.outlineWidth === '2px',
            }
          : null
      })
      if (reached) stops.push(reached)
    }
    const namesOf = (kind) =>
      stops
        .filter((stop) => stop.kind === kind)
        .map((stop) => stop.name)
        .join(' | ')
    const field = (kind, id) =>
      `figure[data-explainer=${kind}] input[data-input=${id}]`
    // A slider: one step, its end and its beginning.
    await page.focus(field('live-figure', 'wait'))
    const slid = []
    for (const key of ['ArrowRight', 'End', 'Home', 'ArrowUp']) {
      await page.keyboard.press(key)
      slid.push(await modelState('live-figure'))
    }
    // A number in the sentence: one step, a typed one, and one that it does not take.
    const typed = []
    await page.focus(field('reactive-document', 'base'))
    await page.keyboard.press('ArrowUp')
    typed.push(await modelState('reactive-document'))
    await page.focus(field('reactive-document', 'tries'))
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('7')
    typed.push(await modelState('reactive-document'))
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('70')
    const halfTyped = await modelState('reactive-document')
    await page.keyboard.press('Enter')
    const refused = await modelState('reactive-document')
    await page.keyboard.press('ArrowDown')
    const afterRefusal = await modelState('reactive-document')
    // With reduced motion Run shows the end at once.
    await page.focus('figure[data-explainer=simulation] [data-run]')
    await page.keyboard.press('Enter')
    const ran = await modelState('simulation')
    await page.focus('figure[data-explainer=simulation] [data-reset]')
    await page.keyboard.press('Space')
    const reset = await modelState('simulation')
    await page.emulateMedia({ reducedMotion: null })
    // Assert
    record(
      'the keyboard operates the small models with reduced motion as the pointer does: every control is reached in reading order with a visible focus ring, the arrow keys, Home, End and typed numbers give the sentence of the rule, a number an input does not take changes nothing and is answered with the ones it takes, Run shows the end at once, and the focus stays on its control',
      { stops, slid, typed, halfTyped, refused, afterRefusal, ran, reset },
      {
        isTheLiveFigureInOrder:
          namesOf('live-figure') ===
          'Reset | Wait | app/ui/search.tsx:10 | app/ui/search.tsx:19',
        isTheSentenceInOrder:
          namesOf('reactive-document') ===
          'Reset | First wait, ms | Factor | Tries | app/lib/retry.ts:4 | app/lib/retry.ts:7',
        isTheSimulationInOrder:
          namesOf('simulation') ===
          'Reset | Time | Run | New jobs a second | app/lib/queue.ts:5 | app/lib/queue.ts:9',
        hasEveryStopARing: stops.every((stop) => stop.hasRing),
        doTheKeysMoveASlider:
          slid.map((state) => state.inputs.wait).join() === '310,600,0,10' &&
          slid.every((state) => isRight('live-figure', state)),
        doesTheFocusStayOnTheSlider: slid.every(
          (state) => state.focused === 'wait',
        ),
        doTheKeysChangeANumber:
          typed[0].inputs.base === 150 &&
          typed[1].inputs.tries === 7 &&
          typed.every((state) => isRight('reactive-document', state)),
        doesHalfANumberChangeNothing:
          halfTyped.said === typed[1].said && halfTyped.note === '',
        isTheRefusedNumberAnswered:
          refused.note === 'Tries takes 2 to 7.' &&
          refused.inputs.tries === 7 &&
          refused.said === typed[1].said &&
          refused.focused === 'tries',
        doesTheNoteGoAway:
          afterRefusal.inputs.tries === 6 &&
          isRight('reactive-document', afterRefusal),
        doesRunShowTheEndAtOnce:
          ran.inputs.now === 30 &&
          ran.run === 'Run' &&
          ran.focused === 'Run' &&
          isRight('simulation', ran),
        doesResetGoBack:
          reset.inputs.now === 0 &&
          reset.focused === 'Reset' &&
          isRight('simulation', reset),
      },
    )
  }
  const readModelsWithoutTheirScript = async () => {
    // Arrange: a reader that does not know the models' script, as an older Codebook: its policy lacks that hash and keeps the others.
    const refusals = []
    const note = (message) => {
      if (/Content Security Policy/.test(message.text()))
        refusals.push(message.text())
    }
    page.on('console', note)
    const address = `${options.url}${options.modelsPage}`
    await page.route(address, async (route) => {
      const response = await route.fetch()
      const headers = response.headers()
      await route.fulfill({
        response,
        headers: {
          ...headers,
          'content-security-policy': headers['content-security-policy'].replace(
            ` 'sha256-${options.modelScriptHash}'`,
            '',
          ),
        },
      })
    })
    // Act
    await openModels(1280)
    const shown = await page.evaluate(() => {
      const isShown = (element) =>
        element.checkVisibility({ visibilityProperty: true })
      const wordsOf = (selector) =>
        [...document.querySelectorAll(`figure[data-explainer] ${selector}`)]
          .filter(isShown)
          .map((element) => element.textContent)
      return {
        controls: wordsOf(':is(button, input, output, label)'),
        labels: wordsOf('.xp-tag'),
        given: wordsOf('.xp-given'),
        prose: wordsOf('.xp-prose'),
        said: wordsOf('.xp-say'),
        bases: wordsOf('.xp-basis').length,
        still: wordsOf('.xp-still'),
        cases: wordsOf('.xp-case-name').length,
        lanes: wordsOf('.xp-lane').length,
      }
    })
    await page.screenshot({ path: `${options.output}/models-no-script.png` })
    await page.unroute(address)
    page.off('console', note)
    // Assert
    record(
      'a reader that does not know the script of the small models refuses it and still shows the first state of each: its label, its inputs as text, its sentence, its drawing, what it is built from and a sentence that says how to operate it, with no control that does nothing',
      { shown, refusals },
      {
        isTheScriptRefused: refusals.length === 1,
        isNoDeadControl: shown.controls.length === 0,
        isEveryModelLabelled:
          shown.labels.length === 5 &&
          shown.labels.every(
            (label) => label === 'Small model, not real execution',
          ),
        areTheInputsShown:
          JSON.stringify(shown.given) ===
            '["Wait: 300 ms","Time: 0 s, New jobs a second: 3","Pause between letters: 150 ms","Time: 300 ms"]' &&
          shown.prose.join() ===
            'When a request fails, wait 100 ms and try again. Each wait is 2 times the one before. There are at most 5 tries.',
        isEverySentenceShown:
          shown.said.length === 5 &&
          shown.said[0] === MODEL_RULES['live-figure']({ wait: 300 }),
        isEveryDrawingShown: shown.cases === 6 && shown.lanes === 19,
        isEveryBasisShown: shown.bases === 5,
        doesEachModelSayHow:
          shown.still.length === 5 &&
          shown.still.every(
            (sentence) =>
              sentence ===
              'To operate this figure, open this Wiki with the newest Codebook.',
          ),
      },
    )
  }
  const startModelsBesideABrokenOne = async () => {
    // Arrange: the served page with another number printed than the record of the first model gives, then with a formula in it that divides by zero at one step.
    const address = `${options.url}${options.modelsPage}`
    const servedWith = async (whole, part) =>
      page.route(address, async (route) => {
        const response = await route.fetch()
        const body = await response.text()
        await route.fulfill({ response, body: body.replace(whole, part) })
      })
    // Act
    await servedWith('make <b>2</b>', 'make <b>3</b>')
    await openModels(1280)
    const edited = {
      first: await modelState('live-figure'),
      second: await modelState('reactive-document'),
    }
    await page.unroute(address)
    await servedWith(
      'count(keys.isSent)&quot;',
      'count(keys.isSent) + 0 / (wait - 310)&quot;',
    )
    await openModels(1280)
    const before = await modelState('live-figure')
    await page.focus('figure[data-explainer=live-figure] input')
    await page.keyboard.press('ArrowRight')
    const stopped = await modelState('live-figure')
    await page.keyboard.press('ArrowLeft')
    const goesOn = await modelState('live-figure')
    await page.unroute(address)
    // Assert
    record(
      'a small model whose printed words are not what its record gives, as a hand-edited page may hold it, stays as printed without controls while the others start, and one that cannot be calculated for an input keeps its last state and says why',
      { edited, before, stopped, goesOn },
      {
        isTheEditedOneStill:
          !edited.first.isLive &&
          Object.keys(edited.first.inputs).length === 0 &&
          edited.first.said.includes(' 3 calls '),
        doTheOthersStart:
          edited.second.isLive && isRight('reactive-document', edited.second),
        isTheStateKept:
          before.isLive &&
          stopped.said === before.said &&
          stopped.inputs.wait === 300,
        isTheReasonSaid: stopped.note === 'A formula divides by zero.',
        doesItGoOn:
          goesOn.inputs.wait === 290 && isRight('live-figure', goesOn),
      },
    )
  }
  const layOutModels = async () => {
    const measured = {}
    // Act: the widths of the product's desktop baseline and the narrowest reader with three columns, in both themes, each model in a later state than its first.
    for (const width of [1600, 1280, 720])
      for (const theme of ['light', 'dark']) {
        await openModels(width)
        if (theme === 'dark') await page.click('button#theme-toggle')
        await page.focus('input[data-input=wait]')
        await page.keyboard.press('Home')
        await page.fill('input[data-input=base]', '1000')
        await page.fill('input[data-input=tries]', '99')
        await page.keyboard.press('Enter')
        await page.focus('input[data-input=now]')
        await page.keyboard.press('End')
        measured[`${width} ${theme}`] = await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const right =
            article.getBoundingClientRect().left + article.clientWidth
          const channelsOf = (colours) => {
            const context = document.createElement('canvas').getContext('2d')
            for (const colour of colours) {
              context.fillStyle = colour
              context.fillRect(0, 0, 1, 1)
            }
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
          }
          const luminanceOf = (colours) =>
            channelsOf(colours)
              .map((value) => value / 255)
              .map((value) =>
                value <= 0.04045
                  ? value / 12.92
                  : ((value + 0.055) / 1.055) ** 2.4,
              )
              .reduce(
                (sum, value, index) =>
                  sum + value * [0.2126, 0.7152, 0.0722][index],
                0,
              )
          const contrastOf = (over, under) => {
            const [one, other] = [
              luminanceOf([under, over]),
              luminanceOf([under]),
            ]
            return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
          }
          const ground = getComputedStyle(document.body).backgroundColor
          const contrasts = {}
          for (const selector of [
            '.xp-tag > span',
            '.xp-say',
            '.xp-say.xp-bad b',
            '.xp-note:not(:empty)',
            '.xp-basis',
            '.xp-name',
            '.xp-amount',
            '.xp-stepper input',
          ])
            contrasts[selector] = contrastOf(
              getComputedStyle(document.querySelector(selector)).color,
              ground,
            )
          for (const selector of ['text.xp-scale', 'text.xp-out'])
            contrasts[selector] = contrastOf(
              getComputedStyle(document.querySelector(selector)).fill,
              ground,
            )
          // Words that stand on a filled mark.
          const word = document.querySelector('text.xp-in.xp-hot')
          contrasts['text.xp-in.xp-hot'] = contrastOf(
            getComputedStyle(word).fill,
            getComputedStyle(word.previousElementSibling).fill,
          )
          return {
            articleOverflowPx: article.scrollWidth - article.clientWidth,
            partsPastTheArticle: [
              ...document.querySelectorAll('figure[data-explainer] *'),
            ].filter(
              (element) =>
                element.checkVisibility({ visibilityProperty: true }) &&
                element.getBoundingClientRect().right > right + 1,
            ).length,
            // A field shows its whole number.
            cutFields: [
              ...document.querySelectorAll('.xp-stepper input'),
            ].filter((input) => input.scrollWidth > input.clientWidth + 1)
              .length,
            contrasts,
          }
        })
        // The label of a model stays in view while its figure does.
        measured[`${width} ${theme}`].labelTopPx = await page.evaluate(() => {
          const article = document.querySelector('.wiki-article')
          const figure = document.querySelector(
            'figure[data-explainer=reactive-document]',
          )
          const top = article.getBoundingClientRect().top
          article.scrollTop +=
            figure.querySelector('.xp-prose').getBoundingClientRect().bottom -
            top
          return (
            figure.querySelector('.xp-tag').getBoundingClientRect().top - top
          )
        })
        await page.screenshot({
          path: `${options.output}/models-${width}-${theme}.png`,
        })
      }
    const layouts = Object.values(measured)
    // Assert
    record(
      'the five small models keep inside the article at 1600, 1280 and 720 px in the light and the dark theme, their fields show whole numbers, their words keep a contrast of at least 4.5, also on a filled mark, and the label of a model stays in view while the reader scrolls through its figure',
      measured,
      {
        doesNothingOverflow: layouts.every(
          (layout) =>
            layout.articleOverflowPx <= 0 && layout.partsPastTheArticle === 0,
        ),
        isNoNumberCut: layouts.every((layout) => layout.cutFields === 0),
        isEveryWordReadable: layouts.every(
          (layout) => Math.min(...Object.values(layout.contrasts)) >= 4.5,
        ),
        doesTheLabelStay: layouts.every(
          (layout) => Math.abs(layout.labelTopPx) <= 1,
        ),
      },
    )
  }
  const openOlderPagesBesideFigures = async () => {
    // Arrange: pages of this Wiki without a figure, as this publisher prints them and in the shell of 0.2.29.0.
    const read = {}
    const refusals = []
    const note = (message) => {
      if (/Content Security Policy/.test(message.text()))
        refusals.push(message.text())
    }
    page.on('console', note)
    // Act
    for (const pagePath of ['index.html', options.pageInTheShellOf02290]) {
      await openWiki(1280, 800, pagePath)
      await page.click('button#theme-toggle')
      read[pagePath] = await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        inlineScripts: document.querySelectorAll('script:not([src])').length,
        figureParts: document.querySelectorAll(
          '[class*="xp-"], [data-explainer]',
        ).length,
      }))
    }
    page.off('console', note)
    // Assert
    record(
      'a page without a figure, as this publisher prints it and as a Wiki published by 0.2.29.0 holds it, is served without a part or a script of the figures, runs its one script and has nothing refused',
      { read, refusals },
      {
        areThemesWorking: Object.values(read).every(
          (entry) => entry.theme === 'dark',
        ),
        hasOnlyTheShellScript: Object.values(read).every(
          (entry) => entry.inlineScripts === 1 && entry.figureParts === 0,
        ),
        isNothingRefused: refusals.length === 0,
      },
    )
  }
  // Each step leaves the page as the next one needs it: the three 1200 px steps of the rail share one load, and so do the two steps after the conflict at 960 px; a step of the reading column loads the page itself, because it asks a question.
  const stepsOfAPage = [
    measureEntryInRow,
    measureNarrowestRow,
    measureReadingColumnInRow,
    measureEntryInColumn,
    measureEntryStates,
    measureRingsInColumns,
    measureRingsAtRailEdges,
    measureReadingColumnInColumns,
    measureAnswerRing,
    followConversationOverChapters,
    drawAnswerWithMarkup,
    measureRailWithRefusal,
    measureRailWithStoppedWatchEnds,
    measureRailWithOpenDetail,
    measureDetailSummaryRingInRow,
    measureOutlineRingInRow,
    measureSingleColumn,
    readEntryFromAccessibilityTree,
    measureRingsAgainstTheirText,
  ]
  for (const step of stepsOfAPage) await step()
  // The same steps once more on the same content in the shell of 0.2.29.0: there the article, the composer, the rail and the entry get their rules from the sheet the reader injects, laid over the stylesheet of that build.
  wikiPage = options.pageInTheShellOf02290
  caseSuffix = ' (on a page in the shell of 0.2.29.0)'
  options.output = `${outputOfTheOverview}/shell-of-0.2.29.0`
  for (const step of stepsOfAPage) await step()
  wikiPage = 'index.html'
  caseSuffix = ''
  options.output = outputOfTheOverview
  for (const step of [
    measureLongTargetInRow,
    readPackageManifestEntriesFromAccessibilityTree,
    measureMissingPage,
    usePageWithReaderIds,
    usePagePublishedWithReaderIdsTwice,
    usePageWithContentScript,
    useOfflinePageWithContentScript,
    usePageWithPlantedScript,
    usePagesPointingAtAPlantedScriptFile,
    usePageWithForeignEditorLinks,
    usePageWithEncodedRefusals,
    usePagesWithOtherHostReferences,
    useAntigravityServedPage,
    useWikiPublishedFromCrlfShell,
    operateFiguresWithThePointer,
    operateFiguresWithTheKeyboard,
    readFiguresWithoutTheirScript,
    startFiguresBesideABrokenOne,
    layOutFigures,
    layOutDrawings,
    operateModelsWithThePointer,
    operateModelsWithTheKeyboard,
    readModelsWithoutTheirScript,
    startModelsBesideABrokenOne,
    layOutModels,
    openOlderPagesBesideFigures,
  ])
    await step()
}

const report = {
  mode,
  qualification:
    'Real Chromium and a Wiki published by the shipped publisher, served by the compiled reader; no editor takes part, so this is not native acceptance.',
  cases: [],
}
/** The sample Wiki and the Wiki published from a reader shell with CRLF line endings, each set once it is published, so the release removes only what exists. */
let wiki
let crlfWiki
/** The update states the check's reader can answer, each as the extension's window would hold it when the page asks; an ended run ends at the moment it is chosen, after the sample Wiki was published, so no publish counts as one that came after it. */
const updateStatuses = {
  idle: () => ({ state: 'idle' }),
  refused: () => ({
    state: 'failed',
    host: 'vscode',
    finishedAt: new Date().toISOString(),
    reason: REFUSAL_REASON,
    isCodebookSentence: true,
    // The start check marks a refusal that names somebody who is still updating: the page then says what held at that time.
    mayBeReplacedLater: true,
    site: 'kept',
    outputDirectory: wiki.outputDirectory,
    outputLabel: '.codebook/wiki',
  }),
  conflict: () => ({
    state: 'conflict',
    host: 'vscode',
    finishedAt: new Date().toISOString(),
    paths: CONFLICT_PATHS,
    cause: 'edited-page',
    site: 'kept',
    outputDirectory: wiki.outputDirectory,
    outputLabel: '.codebook/wiki',
  }),
  watchPastItsBound: () => ({
    state: 'timed-out',
    host: 'vscode',
    finishedAt: new Date().toISOString(),
    timeoutMs: 900_000,
    site: 'kept',
    outputDirectory: wiki.outputDirectory,
    outputLabel: '.codebook/wiki',
  }),
  learnerFiles: () => ({
    state: 'conflict',
    host: 'vscode',
    finishedAt: new Date().toISOString(),
    paths: CONFLICT_PATHS,
    cause: 'learner-file',
    site: 'kept',
    outputDirectory: wiki.outputDirectory,
    outputLabel: '.codebook/wiki',
  }),
}
let answeredUpdateStatus = updateStatuses.idle()
// The flow runs in the browser CLI and cannot reach this process's variables, so it names the state the reader answers next through this address: `<address><name>`.
const updateStatusControl = createServer((request, response) => {
  const chosen = updateStatuses[String(request.url).slice(1)]
  if (chosen) answeredUpdateStatus = chosen()
  response.statusCode = chosen ? 204 : 404
  response.end()
})
// Another host on this machine, which notes every path a page fetches from it; the check asks it what was fetched (`/fetched`) and has it forget (`/forget`).
let fetchedFromOtherHost = []
const otherHost = createServer((request, response) => {
  const path = String(request.url)
  if (path === '/forget') fetchedFromOtherHost = []
  else if (path !== '/fetched') fetchedFromOtherHost.push(path)
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify(path === '/fetched' ? fetchedFromOtherHost : []))
})
let reader
let antigravityReader
let crlfReader
let isBrowserOpen = false
// Every step that makes a resource runs inside the try, so a failed publish, listen or page rewrite still releases what was made before it.
try {
  wiki = await publishSampleWiki()
  crlfWiki = await publishWikiFromCrlfShell()
  // `once` rejects on the server's `error`, so a listen that fails ends the setup instead of waiting forever.
  updateStatusControl.listen(0, '127.0.0.1')
  await once(updateStatusControl, 'listening')
  otherHost.listen(0, '127.0.0.1')
  await once(otherHost, 'listening')
  const otherHostOrigin = `http://127.0.0.1:${otherHost.address().port}`
  // Two chapters get references to that host after the publish, with the Wiki's own image.
  for (const pagePath of Object.values(PAGES_WITH_OTHER_HOST_REFERENCES)) {
    const pageFile = join(wiki.outputDirectory, pagePath)
    await writeFile(
      pageFile,
      (await readFile(pageFile, 'utf8')).replace(
        '</article>',
        `${otherHostReferences(otherHostOrigin)}</article>`,
      ),
    )
  }
  reader = await startDeepWikiReader(
    wiki.outputDirectory,
    wiki.projectRoot,
    // The reader answers the question the check asks in the composer, and leaves the held one running.
    (question) => {
      if (question === HELD_QUESTION) return new Promise(() => {})
      return Promise.resolve(
        question === MARKUP_QUESTION ? MARKUP_ANSWER : ANSWER,
      )
    },
    'vscode',
    () => answeredUpdateStatus,
  )
  // The same published Wiki served for Antigravity IDE (`antigravity-ide`), proving right-rail label, accessibility tree, and link rebinding without touching the static files on disk.
  antigravityReader = await startDeepWikiReader(
    wiki.outputDirectory,
    wiki.projectRoot,
    async () => ANSWER,
    'antigravity-ide',
  )
  // The Wiki published from a reader shell with CRLF line endings has a reader of its own.
  crlfReader = await startDeepWikiReader(
    crlfWiki.outputDirectory,
    crlfWiki.projectRoot,
    async () => ANSWER,
    'vscode',
  )
  // The flow reaches `run-code` as one function in a file it loads itself, written by {@link readerDomFlowText}: a step that throws then ends as one failed case after the cases that passed.
  const flowPath = `${output}/flow.js`
  await writeFile(
    flowPath,
    readerDomFlowText(check, {
      // The reader's address names its overview; the flow opens pages beside it.
      url: new URL('.', reader.url).href,
      antigravityUrl: new URL('.', antigravityReader.url).href,
      output,
      expectedEntryText: `Open in VS Code ${OPEN_TARGET.path}:${OPEN_TARGET.line}`,
      expectedTargetText: `${OPEN_TARGET.path}:${OPEN_TARGET.line}`,
      question: QUESTION,
      heldQuestion: HELD_QUESTION,
      markupQuestion: MARKUP_QUESTION,
      updateStatusControl: `http://127.0.0.1:${updateStatusControl.address().port}/`,
      longSourcePage: LONG_SOURCE_PAGE,
      expectedLongTargetText: `${LONG_SOURCE.path}:${LONG_SOURCE.line}`,
      pageInTheShellOf02290: PAGE_IN_THE_SHELL_OF_02290,
      packageManifestPages: PACKAGE_MANIFEST_PAGES,
      readerIds: READER_IDS,
      readerIdsPage: READER_IDS_PAGE,
      readerIdsPagePublishedBefore: READER_IDS_PAGE_PUBLISHED_BEFORE,
      pageWithContentScript: PAGE_WITH_CONTENT_SCRIPT,
      pageWithPlantedScript: PAGE_WITH_PLANTED_SCRIPT,
      pagesPointingAtThePlantedFile: PAGES_POINTING_AT_THE_PLANTED_FILE,
      pageWithForeignEditorLinks: PAGE_WITH_FOREIGN_EDITOR_LINKS,
      pageWithEncodedRefusals: PAGE_WITH_ENCODED_REFUSALS,
      pagesWithOtherHostReferences: PAGES_WITH_OTHER_HOST_REFERENCES,
      otherHost: otherHostOrigin,
      otherHostWaitMs: OTHER_HOST_WAIT_MS,
      otherHostReferencesFromDisk: pathToFileURL(
        join(wiki.outputDirectory, PAGES_WITH_OTHER_HOST_REFERENCES.thisShell),
      ).href,
      refreshWaitMs: REFRESH_WAIT_MS,
      figuresPage: FIGURES_PAGE.path,
      // As a policy names the script; the check takes it out of the policy to stand for a reader that does not know it.
      figureScriptHash: createHash('sha256')
        .update(explainerScript())
        .digest('base64'),
      modelsPage: MODELS_PAGE.path,
      diagramsPage: DIAGRAMS_PAGE.path,
      modelScriptHash: createHash('sha256')
        .update(modelScript())
        .digest('base64'),
      figureRestMs: FIGURE_REST_MS,
      // The same chapter as a file of the Wiki folder, as a learner opens it without Codebook.
      offlinePageWithContentScript: pathToFileURL(
        join(wiki.outputDirectory, PAGE_WITH_CONTENT_SCRIPT),
      ).href,
      crlfShellUrl: crlfReader.url,
      crlfShellFile: pathToFileURL(join(crlfWiki.outputDirectory, 'index.html'))
        .href,
    }),
  )
  await command(['open', 'about:blank'], 'open')
  isBrowserOpen = true
  Object.assign(
    report,
    flowReportOf(await command(['run-code', `--filename=${flowPath}`], 'flow')),
  )
  assertExpectedOutcome(report)
} finally {
  // The report is kept and each owned resource released on its own, also after a failed assertion or browser call.
  await releaseEach([
    () => writeFile(`${output}/result.json`, reportText(report)),
    async () => {
      if (isBrowserOpen) await command(['close'], 'close')
    },
    async () => {
      if (reader) await reader.close()
    },
    async () => {
      if (antigravityReader) await antigravityReader.close()
    },
    async () => {
      if (crlfReader) await crlfReader.close()
    },
    // A server whose listen failed, or never ran, has nothing to close.
    async () => {
      if (updateStatusControl.listening)
        await new Promise((resolveClosed) =>
          updateStatusControl.close(resolveClosed),
        )
    },
    async () => {
      if (otherHost.listening)
        await new Promise((resolveClosed) => otherHost.close(resolveClosed))
    },
    async () => {
      if (wiki) await wiki.remove()
    },
    async () => {
      if (crlfWiki) await crlfWiki.remove()
    },
  ])
}
console.log(
  JSON.stringify(
    report.cases.map((entry) => ({ name: entry.name, passed: entry.passed })),
  ),
)
