import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { EXPLAINER_FAMILIES } from '../../skills/codebook/explainer-families.mjs'

// Read as text and never imported: loading the script publishes a Wiki, starts its reader and opens a browser.
const scriptUrl = new URL('../wiki-reader-dom-qa.mjs', import.meta.url)

/** A module for `--import` that makes the second server a process starts fail to listen, as a port the system refuses would; the Wiki reader DOM check starts its update-state control first and the other host second, and the publisher starts none. */
const SECOND_LISTEN_FAILS = `import { Server } from 'node:net'

const listen = Server.prototype.listen
let listenCalls = 0
Server.prototype.listen = function (...listenArguments) {
  listenCalls += 1
  if (listenCalls !== 2) return listen.apply(this, listenArguments)
  process.nextTick(() =>
    this.emit('error', Object.assign(new Error('listen EACCES: refused by the test'), { code: 'EACCES' })),
  )
  return this
}
`

// Value: protects=the measured cases of the Wiki reader's right rail, chapter list, reading column, missing-page line and of its own elements on a page that carries their ids (the unit suites read the shell's style sheet and run the page script on a hand-written page, never a layout), and the cases that read the rail entry's link in Chrome's accessibility tree (the unit suites compare the entry as text, never what Chrome computes from it); fails_when=a case is removed or renamed without notice, so a size, a focus ring or a description the cycle's rows and findings name is no longer measured; why_new=Cycle 0046 rows 28, 61, 67, 68, 69, 83, 84, 132 and 137 (design review DR-8 to DR-11, ND-3), rows 330 and 343 (the sentences of a watch past its bound and of a learner's file in the way grew; their case holds the rail's bound), finding 600 (Chrome for Testing on C55 described the entry's link as "package.json :31"), /ship finding F2, follow-up N5 and repeat review SC1 (script in a page's content, or written straight into a page file, must not run under the reader nor from disk), Codex review CX5 (the shell's script of a page published from a shell with CRLF line endings must run), repeat code review OC5 (a link of a page file to a file or another extension in the editor must lose its link), Codex review CX16 (a script file written into the Wiki folder must not run, also through a script tag left open before the reader's own), finding AF6 (an address the publisher refuses today and a refresh must lose their effect), third review W2 (a refresh written with references, a frame's own page and an svg animation of an address must lose their effect), and W3 (a served page and one opened from disk fetch nothing from another host); seam=none
test('the Wiki reader DOM check measures the open control and its states, the row at 720 and 701 px, the focus rings of the rail, the article and the composer with the room they keep, the conversation over two chapters with its Stop, its fold and its Clear, the conversation’s ring, the rail at 960 x 600 with a refused start, the watch-bound and learner-file end sentences and a conflict, a long source path, the open control’s name and description in Chrome’s accessibility tree, the single column, the missing-page line, two pages whose headings carry the reader’s ids, a page whose content carries script, served and opened from disk, a page file with a script written into it, two page files that point at a script file written into the Wiki folder, a page file with links to a file and to another extension in the editor, of another editor’s scheme and a refresh, a page file with a refresh written with a reference, a frame’s own page and an animated link, two page files with references to another host, an Antigravity-served overview and chapter, and a Wiki published from a reader shell with CRLF line endings', async () => {
  // Arrange
  const script = await readFile(scriptUrl, 'utf8')

  // Act: the name of every case the check records, in the order it records them.
  const caseNames = [
    ...script.matchAll(/^ {4}record\(\n {6}'([^'\n]+)',$/gm),
  ].map(([, name]) => name)

  // Assert
  assert.deepEqual(caseNames, [
    'in the Wiki reader at 720 px the open control of the right rail keeps its label on one line, its target wraps under the label without widening the control and keeps its line number whole, the outline is no narrower than the control and at least 160 px wide, and the output block keeps Change location on one line',
    'in the Wiki reader at 701 px, the narrowest window whose right rail is a row, the output block keeps Change location on one line, the outline is at least 160 px wide, the open control keeps its label on one line, and the row ends inside the rail and the page',
    'in the Wiki reader at 720 px the room the article and the composer keep for focus rings moves nothing: every part of the reading column stands where it stands without the room, at rest it is drawn the same, and an open answer leaves it so',
    'in the Wiki reader at 720 px the keyboard focus ring of every control of the article and the composer is whole, also of one the keyboard scrolled back from the edge: Relevant source files, a link of the article, the question field, Ask Codebook, the conversation with its buttons and a citation, and the connection line',
    'in the Wiki reader at 590 px a reader far up in a long article sees the question field and its button without scrolling, also below an answer, keeps the place in the article while typing and asking, and the article keeps the larger part of the window until a question is asked',
    'in the Wiki reader at 1200 px the open control names the file and the line it opens under a link that holds the label alone and is described by them, keeps the colon and the line number on one line, and is no wider than the right rail, and neither the rail nor the chapter list scrolls sideways for an entry that cannot break',
    'the open control of the right rail answers the pointer on its label and on its target with a fill and a link-coloured border, without a transition, darkens while pressed, follows its link from a press on the target, and its keyboard focus ring lies inside the whole block',
    'in the Wiki reader at 1200 px the keyboard focus ring of a chapter link, of an outline link and of the Change location link is whole: no side of it lies outside the column that scrolls',
    'in the Wiki reader at 1200 px a control of the right rail that the keyboard scrolls back from the upper or the lower edge keeps its whole focus ring: Update LLM Wiki and Change location',
    'in the Wiki reader at 1200 px the room the article and the composer keep for focus rings moves nothing: every part of the reading column stands where it stands without the room, at rest it is drawn the same, and an open answer leaves it so',
    'in the Wiki reader at 1200 px the keyboard focus ring of every control of the article and the composer is whole, also of one the keyboard scrolled back from the edge: Relevant source files, a link of the article, the question field, Ask Codebook, the conversation with its buttons and a citation, and the connection line',
    'the button of the question form keeps its edges when Ask Codebook becomes Stop, so it does not move away from under the pointer',
    'a page of the Wiki shows no conversation before the first question; a running question goes on in the next chapter, shows its words as text, is stopped there, stays folded after a reload, and Clear conversation leaves the page as before with the focus in the field',
    'an answer is drawn in headings, lists, quotes, tables and code with a link beside its sentence, its markup shows as text and runs nothing, its only links open a source line in the editor, and the conversation leaves the article at least two fifths of the column at 1280 x 800 and 960 x 600',
    'in the Wiki reader at 1200 px the conversation has the reader’s own keyboard focus ring, 2 px in the link colour, drawn inside its own box and whole inside the composer',
    'in the Wiki reader at 960 x 600 the right rail is at most 45vh high and shows the whole sentence of a refused update and its output line without a scrollbar, while a long outline scrolls inside 160 px',
    'in the Wiki reader at 960 x 600 the right rail is at most 45vh high and shows the whole sentence of a VS Code watch in which nothing was written for 20 minutes, with the steps for a chat that waits, still works or stopped, and its output line without a scrollbar',
    'in the Wiki reader at 960 x 600 the right rail is at most 45vh high and shows the whole sentence of a VS Code update that stopped on twelve files of the learner’s, with the chat that was not stopped, and its output line without a scrollbar',
    'in the Wiki reader at 960 x 600 the page of a conflict of twelve files shows its whole sentence and its output line in a rail of at most 45vh, and the list of the files, opened by a press, scrolls inside 84 px (14vh) and adds no more than that to the rail',
    'in the Wiki reader at 960 px the keyboard focus ring of the summary of an open update detail lies inside the detail that scrolls',
    'in the Wiki reader at 960 px the keyboard focus ring of an outline link lies inside the outline that scrolls',
    'in the Wiki reader at 1440 x 900 and 960 x 800 the keyboard focus ring of an outline link and of a chapter link, also of one whose title cannot break, leaves at least 2 px between the ring and the text on both sides, the text starts where it starts without the ring, and the ring lies inside the part that scrolls',
    'in the Wiki reader at 960 x 600 the rail entry of a source whose path is about 200 characters long shows eight lines of the path at rest, so the rail stays at most 45vh high, describes its link by the whole path, and shows the whole path while the pointer rests on it or its link has the keyboard focus',
    'Chrome’s accessibility tree gives the open control of the right rail as a link named Open in VS Code and described by the file and line it opens as written, extension/src/runtimeSupport/utils/removeAbandonedProfiles.ts:95, with no space where the shown path may wrap, and the entry gives assistive technology no other text than the label and that file and line',
    'Chrome’s accessibility tree gives the open control of a page whose first source is package.json line 31, as this publisher prints it, as a link named Open in VS Code and described by package.json:31 with no space before the colon, and the entry gives assistive technology no other text than the label and that file and line',
    'Chrome’s accessibility tree gives the open control the reader completes on a page in the shell of 0.2.29.0 whose first source is package.json line 31 as a link named Open in VS Code and described by package.json:31 with no space before the colon, and the entry gives assistive technology no other text than the label and that file and line',
    'Chrome’s accessibility tree gives the open control of a page published by a build of Cycle 0046 before finding 600, whose link was described by the target shown beside it with its wrap point, as a link named Open in VS Code and described by package.json:31 with no space before the colon once the reader serves it, and the entry gives assistive technology no other text than the label and that file and line',
    'in the Wiki reader at 640 px the single column keeps its rail and its composer as before: no cap on the rail, the outline or an open detail, the open control has its margin, the output block may shrink, and the composer has no height limit and its own bottom padding',
    'the overview opened in place of a missing page has its status line in the page, empty and without a box, before the line gets its sentence 150 ms after the load, and names the missing page in the document title at once',
    'on a page whose headings were authored with the reader’s own ids every such id stands once in the served page, the headings, their outline entries and the links to them carry page- before the id, and the outline, the theme button, the question form with its label and its answer, the rail entry and the keyboard help work',
    'a page published with the reader’s ids also on its headings is served without an error and the reader still finds its own elements: the outline entry reaches its heading, the theme button works, a question is answered on the page and its answer shows, the question field is labelled, the status region and the rail entry’s target get ids of their own, and the keyboard help is named by its own title',
    'a page whose content carries an event attribute and a javascript: link, as a Wiki published before the publisher refused them, runs neither under the reader, while the shell’s theme button and the reader’s own script work',
    'a script written straight into a page file of the Wiki folder does not run under the reader, while the script of the shell of 0.2.29.0 that page carries (its theme button) and the reader’s own script run',
    'a script file written into the Wiki folder and named by its manifest runs under the reader neither from a script tag of a page nor from one a page leaves open before the reader’s own, while the shell’s theme button works on both pages and the reader’s own script on the first',
    'a page whose file got links to a file and to another extension in the editor, a link of another editor’s scheme and a refresh to another page is served with the links’ text but without their links and without the refresh, and the rail entry still opens its source in the editor through Codebook',
    'a page whose file got a refresh written with a reference without its semicolon, a frame with a page of its own and an svg animation of a link’s address is served without the refresh, the frame’s page or the animated address',
    'a page of this build’s shell and one of 0.2.29.0’s whose files refer to images, a frame, a style sheet, a sound and a background of another host fetch none of them, served or opened from disk, while the Wiki’s own image loads',
    'a published overview and chapter served by Antigravity IDE label the right-rail entry Open in Antigravity on one line without rail overflow in Chrome’s accessibility tree and bind right-rail, relevant-source, authored inline, update and settings links to antigravity-ide://laststance.codebook/',
    'a page the publisher rendered from a reader shell with CRLF line endings, as a Windows checkout holds it, runs its theme button under the reader and opened from disk',
    'a page opened from disk whose content carries an event attribute and a javascript: link runs neither, while the shell’s theme button works and the page says it is an offline copy',
    'the field above the chapter list finds headings of all pages by the keyboard: the / key opens it and keeps the reading place, a hit is one line below its page, arrows reach it with a visible ring and never behind the field, Enter in the field opens the section of the first hit, the Enter that ends a Japanese word opens nothing, a first sentence is shown where it is the reason, Escape clears, the key types a / in the question field and stands in the list of shortcuts, and before any script the chapter list is all there is',
    'the field above the chapter list finds headings by the keyboard on a page opened from disk, and opens the section in its own file',
    'the pointer operates a Decision Table, a Code Step Tour and Numbered Callouts: each case lights its row, Next, Back, a file and a step show their lines, and each reason lights its line, while nothing moves or starts by itself',
    'the keyboard operates the three figures by Enter and by Space with reduced motion as the pointer does, reaches their controls and links in reading order with a visible focus ring, and keeps the focus on the pressed control, also at the end of a tour',
    'a reader that does not know the script of the figures refuses it and still shows the first state of each: every case, every step, the code of the first step, every reason, every link and a sentence that says how to operate them, with no button that does nothing, while the theme button works',
    'a figure whose printed parts are not whole, as a hand-edited page may hold it, stays as printed without its controls, and the two figures beside it still start',
    'the three figures keep inside the article at 1600, 1280 and 720 px in the light and the dark theme, the reader itself does not move with its article, and the words of a lit row, a lit step and a step still ahead and the number of every code line keep a contrast of at least 4.5',
    'a flow of an older record, a flow with a decision and two ways back in Japanese and a sequence of four parts stand whole in the article at 800, 1100 and 1600 px in the light theme, the dark theme and forced colours, and a sequence of eight parts scrolls in the narrow ones and shows that it goes on: no arrow passes behind a node it neither leaves nor reaches, no label or box covers another one, the words stay inside their boxes at 13 px, every line and word differs from the paper, and code a chat marked with backticks is shown as code',
    'a page without a figure, as this publisher prints it and as a Wiki published by 0.2.29.0 holds it, is served without a part or a script of the figures, runs only the scripts of its shell and has nothing refused',
  ])
})

test('the Wiki reader DOM check loads its flow from a file without eval, and reads the compiled reader and the publisher beside the script', async () => {
  // Arrange
  const script = await readFile(scriptUrl, 'utf8')

  // Act: the two ways a script turns text into code on its own, the call that runs the flow, and what the script imports from the product.
  const textRunAsCode = script
    .split('\n')
    .flatMap((line, index) =>
      /\beval\b|\bnew Function\b/.test(line)
        ? [`${index + 1}: ${line.trim()}`]
        : [],
    )
  const flowCommands = script.match(/command\(\['run-code', .*\], 'flow'\)/g)
  const productImports = [
    ...script.matchAll(/from '(\.\.\/(?:dist|skills)\/[^']+)'/g),
  ].map(([, specifier]) => specifier)

  // Assert
  assert.deepEqual(textRunAsCode, [])
  assert.deepEqual(flowCommands, [
    "command(['run-code', `--filename=${flowPath}`], 'flow')",
  ])
  assert.deepEqual(productImports, [
    '../dist/deepWikiReader.js',
    '../skills/codebook/explainer-families.mjs',
    '../skills/codebook/publish-wiki.mjs',
  ])
})

// Value: protects=the measured cases of a site published by 0.2.29.0, whose pages carry that build's stylesheet under the rules the reader injects; fails_when=the check no longer runs the steps of a page on the page in the shell of 0.2.29.0, or runs fewer of them there, or the shell kept beside the check is no longer the file the tag v0.2.29.0 shipped, so the injected rules are laid out against another stylesheet than a learner's old site has; why_new=Cycle 0046 row 138 (the pages named "published by 0.2.29.0" were pages of today's shell); seam=none
test('the Wiki reader DOM check runs the steps of a page a second time on the same content in the shell of 0.2.29.0, and that shell is the file the tag v0.2.29.0 shipped', async () => {
  // Arrange
  const script = await readFile(scriptUrl, 'utf8')
  // Read with LF line endings, as the check reads it, so a checkout that holds it with CRLF names the same file.
  const shellOf02290 = (
    await readFile(
      new URL('../fixtures/reader-shell-0.2.29.0.txt', import.meta.url),
      'utf8',
    )
  ).replace(/\r\n?/g, '\n')

  // Act: the steps of a page, how often the check runs them, what it adds to the name of a case of the second run, and the shell's digest.
  const stepsOfAPage = /const stepsOfAPage = \[([^\]]+)\]/
    .exec(script)?.[1]
    .split(',')
    .map((step) => step.trim())
    .filter(Boolean)
  const runs = script.match(
    /for \(const step of stepsOfAPage\) await step\(\)/g,
  )
  const namedInTheSecondRun = /caseSuffix = '([^']+)'/.exec(script)?.[1]
  const digest = createHash('sha256').update(shellOf02290).digest('hex')

  // Assert: the digest is that of `git show ae9c1f2:extension/skills/codebook/reader-shell.html`.
  assert.deepEqual(stepsOfAPage, [
    'measureEntryInRow',
    'measureNarrowestRow',
    'measureReadingColumnInRow',
    'measureQuestionFieldInOneColumn',
    'measureEntryInColumn',
    'measureEntryStates',
    'measureRingsInColumns',
    'measureRingsAtRailEdges',
    'measureReadingColumnInColumns',
    'measureAnswerRing',
    'followConversationOverChapters',
    'drawAnswerWithMarkup',
    'measureRailWithRefusal',
    'measureRailWithStoppedWatchEnds',
    'measureRailWithOpenDetail',
    'measureDetailSummaryRingInRow',
    'measureOutlineRingInRow',
    'measureSingleColumn',
    'readEntryFromAccessibilityTree',
    'measureRingsAgainstTheirText',
  ])
  assert.equal(runs?.length, 2)
  assert.equal(namedInTheSecondRun, ' (on a page in the shell of 0.2.29.0)')
  assert.equal(
    digest,
    'eb35cdfedadf3542fa601391c34c21bc56d0736c7798d21f2ab7b6b3f4b67442',
  )
})

/** A stand-in for the compiled reader the check imports (`../dist/deepWikiReader.js`): the setup this test makes fail stops before the check starts a reader, so the stand-in only has to load, and it says so if it is ever started. */
const READER_STAND_IN = `export function startDeepWikiReader() {
  throw new Error('The compiled reader is not started in this test: its setup fails before the check starts a reader.')
}
`

/**
 * Writes the module for `--import` that has the check load {@link READER_STAND_IN} in place of the compiled reader; called by the setup-failure test, which runs in the package lane, where the checkout's package producer cleans and rebuilds `extension/dist` beside it (test-execution guide, "Ordering and ownership").
 * @param directory - The test's own temporary folder, which receives the stand-in, the resolve hook and the module that registers it.
 * @returns The path of the module that registers the resolve hook.
 * @example await writeReaderStandIn(directory) // => '/tmp/codebook-wiki-dom-setup-x/use-reader-stand-in.mjs'
 */
async function writeReaderStandIn(directory) {
  const standIn = join(directory, 'reader-stand-in.mjs')
  const hooks = join(directory, 'reader-stand-in-hooks.mjs')
  const registrar = join(directory, 'use-reader-stand-in.mjs')
  await writeFile(standIn, READER_STAND_IN)
  await writeFile(
    hooks,
    `export async function resolve(specifier, context, nextResolve) {
  if (specifier === '../dist/deepWikiReader.js' && context.parentURL === ${JSON.stringify(scriptUrl.href)})
    return { url: ${JSON.stringify(pathToFileURL(standIn).href)}, shortCircuit: true }
  return nextResolve(specifier, context)
}
`,
  )
  await writeFile(
    registrar,
    `import { register } from 'node:module'
register(${JSON.stringify(pathToFileURL(hooks).href)})
`,
  )
  return registrar
}

// Value: protects=a developer's or a CI runner's temporary folder, which a Reader DOM run that fails before its browser opens must not fill with published Wikis; fails_when=a setup step after the first publish (the second publish, a server's listen, the rewrite of a page) fails and the check exits without removing the temporary projects it already published; why_new=OCR6-3: the setup ran before the try whose finally releases each resource, so a failed listen left both temporary projects behind; seam=a module in --import that makes the second listen of the process fail, and a resolve hook that loads a stand-in for the compiled reader, so the test reads nothing of the checkout's dist, which the package producer cleans and rebuilds beside it in the package lane (second /ship gate run, FX-F-1); no_claim=the release after a failure in the browser, which needs playwright-cli
test('the Wiki reader DOM check removes the temporary projects it already published when a server of its setup cannot listen', async (context) => {
  // Arrange: an empty temporary folder of the run's own, and an output folder beside it.
  const directory = await mkdtemp(join(tmpdir(), 'codebook-wiki-dom-setup-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const temporary = join(directory, 'temporary'),
    output = join(directory, 'output'),
    preload = join(directory, 'second-listen-fails.mjs')
  await mkdir(temporary)
  await writeFile(preload, SECOND_LISTEN_FAILS)
  const readerStandIn = await writeReaderStandIn(directory)
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name !== 'NODE_TEST_CONTEXT',
    ),
  )

  // Act
  const result = await new Promise((resolveResult, reject) => {
    const child = spawn(
      process.execPath,
      [
        `--import=${pathToFileURL(readerStandIn).href}`,
        `--import=${pathToFileURL(preload).href}`,
        fileURLToPath(scriptUrl),
        'verify',
        output,
      ],
      {
        env: {
          ...inherited,
          TMPDIR: temporary,
          TMP: temporary,
          TEMP: temporary,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolveResult({ code, stderr }))
  })

  // Assert: the run failed on the refused listen, and neither the sample Wiki's nor the CRLF Wiki's project is left.
  assert.equal(result.code, 1, result.stderr)
  assert.match(result.stderr, /listen EACCES: refused by the test/)
  assert.deepEqual(
    (await readdir(temporary)).filter((name) => name.startsWith('codebook-')),
    [],
  )
})

// Value: protects=the measured cases of each family of figures; fails_when=a case of a family is removed or renamed without notice, or a family of the list brings no cases; why_new=Cycle 0211 (each family brings its cases in a file of its own); seam=none
test('the Wiki reader DOM check runs the cases of every family of figures, each from its own file', async () => {
  // Arrange: the first family's cases stand in the script itself.
  const script = await readFile(scriptUrl, 'utf8')
  const files = {
    'explainer-models.mjs': 'smallModels.mjs',
    'explainer-structure.mjs': 'structure.mjs',
    'explainer-comparing.mjs': 'comparing.mjs',
    'explainer-reading.mjs': 'reading.mjs',
    'explainer-practising.mjs': 'practising.mjs',
  }

  // Act
  const caseNames = {}
  for (const [module, file] of Object.entries(files))
    caseNames[module] = [
      ...(
        await readFile(
          new URL(`../wiki-figures/${file}`, import.meta.url),
          'utf8',
        )
      ).matchAll(/^ {4}record\(\n {6}'([^'\n]+)',$/gm),
    ].map(([, name]) => name)

  // Assert
  assert.deepEqual(
    ['explainer-lines.mjs', ...Object.keys(files)],
    EXPLAINER_FAMILIES.map(({ module }) => module),
  )
  for (const file of Object.values(files))
    assert.ok(script.includes(`'./wiki-figures/${file}'`), file)
  assert.deepEqual(caseNames, {
    'explainer-models.mjs': [
      'the pointer operates the five small models: each slider, each button in a sentence and Reset give the sentence that the rule gives for the shown inputs, the figures of the cases follow, the clock of a Simulation runs only after Run and stops at Pause and at its end, and every model says all the time that it is not real execution',
      'the keyboard operates the small models with reduced motion as the pointer does: every control is reached in reading order with a visible focus ring, the arrow keys, Home, End and typed numbers give the sentence of the rule, a number an input does not take changes nothing and is answered with the ones it takes, Run shows the end at once, and the focus stays on its control',
      'a reader that does not know the script of the small models refuses it and still shows the first state of each: its label, its inputs as text, its sentence, its drawing, what it is built from and a sentence that says how to operate it, with no control that does nothing',
      'a small model whose printed words are not what its record gives, as a hand-edited page may hold it, stays as printed without controls while the others start, and one that cannot be calculated for an input keeps its last state and says why',
      'the five small models keep inside the article at 1600, 1280 and 720 px in the light and the dark theme, their fields show whole numbers, their words keep a contrast of at least 4.5, also on a filled mark, and the label of a model stays in view while the reader scrolls through its figure',
    ],
    'explainer-structure.mjs': [
      'in the Wiki reader a row of a tree folds and opens, a chosen prop, part, number, area or level shows its own words and code, lights what belongs to it, and nothing moves',
      'every button and link of the structure figures is reached with the Tab key and shows its ring, Enter folds a row and Space chooses an area, and the key keeps its place',
      'a reader that does not know the script of the structure figures still shows every row of the trees, the whole matrix, the sketch and the first level, with no control that does nothing and a sentence that says how to operate each',
      'the seven structure figures keep inside the article at 1600, 1280, 720 and 340 px in the light and the dark theme, and every word of them keeps a contrast of at least 4.5',
    ],
    'explainer-comparing.mjs': [
      'the pointer switches a Before / After Toggle between both versions while no unchanged line moves, unfolds the lines around a part of a Literate Diff, narrows a Comparison Matrix by a shared value and to two names, and opens and leaves the folders of a Treemap in its list and on its map, while nothing starts by itself',
      'the keyboard operates the four figures that compare and measure by Enter and by Space with reduced motion as the pointer does, reaches their controls and links in reading order with a visible focus ring, and keeps the focus on the pressed control, or on Back when a folder opens and its name goes away',
      'a reader that does not know the script of the figures that compare and measure refuses it and still shows the first state of each: both versions with their sentences, every part of the change, the whole table, the map with its list and the described parts, with no control that does nothing',
      'a Comparison Matrix without one of its cells and a Treemap whose folder leads nowhere, as a hand-edited page may hold them, stay as printed without their controls, and the two figures beside them still start',
      'the four figures that compare and measure keep inside the article at 1600, 1280 and 720 px and inside 300 px in the light and the dark theme, every label of the map stands inside its cell, the words of a removed and an added line keep a contrast of at least 4.5, and a printed page holds both versions',
    ],
    'explainer-reading.mjs': [
      'the pointer operates the seven figures that help to read code: words and signs light each other, a step lights its lines and keeps them when only the steps are shown, a word opens and closes its lines, the three levels show the lines worked out by hand, a type opens inside a type, an answer gets its reason at once, and the tracks take exactly the texts the browser reads as a JSON number',
      'the keyboard operates the figures that help to read code as the pointer does: every word, step, level, answer and sample is reached in reading order with a visible focus ring, Enter and Space press it, the focus stays where it was, the page does not move under a pressed word, and each press says what changed',
      'a reader that does not know the script of this family refuses it and still shows every figure with its words: the list of what belongs together, each step with its lines, every detail and every type open, the names of the code, every example filled in, the samples with their answers, and a sentence that says how to operate it, with no control that does nothing',
      'a figure of this family whose printed form is not what its kind needs, as a hand-edited page may hold it, stays as printed without controls, while the others start',
      'the seven figures that help to read code keep inside the article at 1600, 1280, 720 and 340 px in the light and the dark theme with everything open, each rule of the tracks has one drawing for each width with its words inside their stops, and every word keeps a contrast of at least 4.5, also where it is lit, left out or struck through',
    ],
    'explainer-practising.mjs': [
      'the pointer answers a Quiz and a Parsons Problem: nothing of an answer shows before, a press shows at once why the answer is right or wrong with the right one and its line, lines move by dragging and by their buttons, Check names the first place that is not right with the reason of its line, two free lines are right in both orders, and nothing of an answer is kept or sent',
      'the pointer goes through a Scene Player and a Scrollytelling: Back and Next show each scene with what the things hold, Play goes on only after its press and stops at Pause, at another press and at the last scene, and while the page moves under the wheel the lines stay beside the text and light up part by part, to the last part and back, with every turn of the wheel moving the article, and a part the reader pressed stays lit until the reading comes to it',
      'where the code beside a text is higher than the window, it shows only the lines around those of the part, which stay in view, and in a higher window all of them again',
      'a second finger takes no line of a Parsons Problem while the first one holds one, and no line stays held when both are gone',
      'the keyboard operates the four figures by Enter and by Space with reduced motion as the pointer does: every control and link is reached in reading order with a visible focus ring, each part of a Scrollytelling lights its lines when its heading is reached, and the focus stays on the pressed control, also on a line that moves and at both ends',
      'a reader that does not know the script of the four figures refuses it and still shows a Quiz with its answers and a Parsons Problem with its lines, each with its solution behind a line the reader opens, every scene with its picture and every part of a text with its own lines, with no control that does nothing',
      'a Quiz, a Parsons Problem, a Scene Player or a Scrollytelling whose printed parts are not whole, as a hand-edited page may hold it, stays as printed without its controls while the three others start',
      'the four figures keep inside the article at 1600, 1280 and 720 px and in a column of 300 px in the light and the dark theme, the reader itself does not move with its article, their words keep a contrast of at least 4.5, also on a right, a wrong and a lit place, and the lines of a text stand beside it where there is room and else below their own part',
      'on paper the four figures show everything: the reasons of a Quiz and of a Parsons Problem, every scene below the one before, and every part of a text with its own lines',
    ],
  })
})

// Value: protects=the measured cases on finding the way through a Wiki, which no unit suite can see; fails_when=a case is taken out, or the check no longer runs their file; why_new=Cycle 0209; seam=none; no_claim=that the cases pass (the check itself)
test('the Wiki reader DOM check opens a large and a small Wiki and measures the theme, the chapters, the path, the search by files, the languages, the folders left out, cut lines and the look', async () => {
  // Arrange
  const script = await readFile(scriptUrl, 'utf8')
  const way = await readFile(
    new URL('../wiki-way/check.mjs', import.meta.url),
    'utf8',
  )

  // Act
  const caseNames = [...way.matchAll(/^ {4}record\(\n {6}'([^'\n]+)',$/gm)].map(
    ([, name]) => name,
  )

  // Assert
  assert.ok(script.includes("from './wiki-way/check.mjs'"))
  assert.ok(script.includes('figureFlowText(checkWay, {'))
  assert.deepEqual(caseNames, [
    'the first page of a Wiki has the theme of the system, a chosen theme holds on the next page, in another tab and on the way back, served and opened from disk, and no page draws a frame in the other theme',
    'in a browser that keeps nothing for a page each page has the theme of the system and follows it, the theme button works on the page that is open, and nothing fails',
    'a Wiki of sixteen pages opens the chapter of the open page alone, the pointer and the keyboard open and close the others with a visible focus ring, a page of an opened chapter is reached by the keyboard, a Wiki of six pages shows all its chapters open, and the open page stands in view in the list, also in a low window at 640, 960 and 1280 px',
    'without a script the chapters open and close by the pointer and the keyboard, the page has the theme of the system, and no button or field stands there that does nothing',
    'a path stands above the title: the chapter, the page above this one as a link that opens it, and this page; a page below no other one shows its chapter and itself',
    'the field above the chapters finds a section by the file, the folder and the name it cites and says by which file, also by a call, a member and a line number as code and tools write them, where every piece has to be cited together; a word inside a name and signs alone find nothing, a hit by its own words names no file, and a page opened from disk finds the same',
    'the title, the article, the path, the chapters, the pages of the list, the outline, the hits and the words of a figure declare the language the Wiki is written in, Codebook’s own words among them stay declared as English, and a Wiki that names no language declares none',
    'Index details names the folders with indexed files of which no page cites one',
    'the panel of Index details, opened by the keyboard, stands whole in the window below its button at 640 to 1600 px, with a project folder of thirty characters, and nothing covers it',
    'a line of cited code longer than 400 characters is cut in a figure and in the quotation of a diagram, says there how many characters it has, and whoever copies it copies that too',
    'the chapters, the path, the hits and a cut line keep inside their column at 640, 960, 1280 and 1600 px in the light and the dark theme with a contrast of at least 4.5, and nothing moves',
  ])
})
