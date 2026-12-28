import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type * as deepWikiReaderModule from '../deepWikiReader'
import { startDeepWikiReader } from '../deepWikiReader'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { WikiAnswer } from '../utils/answerDeepWikiQuestion'
import type * as readWikiFileToOpenModule from '../utils/readWikiFileToOpen'
import { readWikiFileToOpen } from '../utils/readWikiFileToOpen'
import {
  createWikiConversation,
  type WikiConversation,
  type WikiTurnRun,
} from '../wikiConversation'

import {
  createLinkIfAllowed,
  LINK_NOT_ALLOWED,
} from './utils/createLinkIfAllowed'
import { loadModule } from './utils/loadModule'
import { textOfBlocks } from './utils/textOfBlocks'
import { WHOLE_READING } from './utils/wholeReading'
import { wikiReaderClient } from './utils/wikiReaderClient'
import { writeMinimalWiki } from './utils/writeMinimalWiki'
import { writeWikiSources } from './utils/writeWikiSources'

const SOURCE_FILES = {
  'src/a.ts': 'export const a = 1\n',
  'src/b.ts': 'export const b = 1\n',
}

/** An answer that read and cites one file. */
const answerFrom = (path: string, sha256: string): WikiAnswer => ({
  answer: `It is in ${path}.`,
  citations: [{ mark: 'S1:1', path, line: 1, sha256, uri: 'unused' }],
  ...WHOLE_READING,
  readSources: [{ path, sha256, shown: 1, total: 2 }],
})

/**
 * Opens a Wiki of two files whose questions a test answers.
 * @param context - The test, which closes the readers.
 * @param startReader - Starts a reader; a test that holds one of its reads gives its own.
 * @returns `open` starts a reader over the same conversation, as opening the Wiki again does; `exclude` publishes the Wiki with exclusions; `runs` lists what each question was started with.
 */
async function openWiki(
  context: TestContext,
  startReader = startDeepWikiReader,
): Promise<{
  open(): Promise<Awaited<ReturnType<typeof startDeepWikiReader>>>
  exclude(paths: string[]): Promise<void>
  /** Publishes the Wiki with these sources alone and names no exclusion. */
  include(paths: string[]): Promise<void>
  /** Publishes the Wiki with these pages, in a language when one is named. */
  publishPages(pages: unknown[], language?: string): Promise<void>
  runs: { question: string; run: WikiTurnRun; paths: string[] }[]
  answerNext(answer: Promise<WikiAnswer> | WikiAnswer): void
  conversation: WikiConversation
  root: string
  hashOf(path: string): string
}> {
  const { root, sources } = await writeWikiSources(context, SOURCE_FILES)
  const { outputDirectory, manifestPath } = await writeMinimalWiki(root)
  const publish = (
    excludedPaths: string[],
    includedPaths = Object.keys(SOURCE_FILES),
    written: { pages: unknown[]; language?: string } = { pages: [] },
  ): Promise<void> =>
    writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        repositoryRoot: root,
        ...written,
        assets: [],
        excludedPaths,
        includedSources: sources.filter(({ path }) =>
          includedPaths.includes(path),
        ),
      }),
    )
  await publish([])
  const conversation = createWikiConversation()
  const runs: { question: string; run: WikiTurnRun; paths: string[] }[] = []
  const answers: (Promise<WikiAnswer> | WikiAnswer)[] = []
  return {
    async open() {
      const reader = await startReader(
        outputDirectory,
        root,
        async (question, allowed, run) => {
          runs.push({ question, run, paths: allowed.map(({ path }) => path) })
          const answer = answers.shift()
          if (!answer) return new Promise<WikiAnswer>(() => {})
          return answer
        },
        'vscode',
        undefined,
        undefined,
        conversation,
      )
      context.after(() => reader.close().catch(() => {}))
      return reader
    },
    exclude: (paths): Promise<void> => publish(paths),
    include: (paths): Promise<void> => publish([], paths),
    publishPages: (pages, language): Promise<void> =>
      publish([], undefined, { pages, language }),
    runs,
    answerNext: (answer) => answers.push(answer),
    conversation,
    root,
    hashOf: (path) => sources.find((source) => source.path === path)!.sha256,
  }
}

/**
 * Loads a reader whose reads of the manifest a test can hold once each has its text, as a slow disk does.
 * @returns `startReader`; `holdNextRead` holds the next read and resolves once it is held; `letItGoOn` ends the hold.
 */
async function createHoldingReader(): Promise<{
  startReader: typeof startDeepWikiReader
  holdNextRead(): Promise<void>
  letItGoOn(): void
}> {
  let hold: { wait: Promise<void>; noteHeld(): void } | undefined
  let letItGoOn = (): void => {}
  const holdingReader: typeof readWikiFileToOpenModule = {
    readWikiFileToOpen: async (...parameters) => {
      const file = await readWikiFileToOpen(...parameters)
      const held = parameters[1] === 'manifest' ? hold : undefined
      if (!held) return file
      hold = undefined
      held.noteHeld()
      await held.wait
      return file
    },
  }
  const { startDeepWikiReader: startReader } = await loadModule<
    typeof deepWikiReaderModule
  >(
    join(__dirname, '..', 'deepWikiReader.js'),
    { './utils/readWikiFileToOpen': holdingReader },
    { URL },
  )
  return {
    startReader,
    holdNextRead: (): Promise<void> =>
      new Promise((resolve) => {
        const wait = new Promise<void>((end) => {
          letItGoOn = end
        })
        hold = { wait, noteHeld: resolve }
      }),
    letItGoOn: (): void => letItGoOn(),
  }
}

// Bug: opening the Wiki again, or another chapter of it, forgot the conversation.
test('a Wiki opened again shows the questions, answers and links of before, and a page gets only the turns that changed since it last asked', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  const firstReader = await wiki.open()
  wiki.answerNext(answerFrom('src/a.ts', wiki.hashOf('src/a.ts')))
  await wikiReaderClient(firstReader.url).ask('Where is a?')
  await firstReader.close()

  // Act
  const reader = wikiReaderClient((await wiki.open()).url)
  const restored = await reader.read()
  wiki.answerNext(answerFrom('src/b.ts', wiki.hashOf('src/b.ts')))
  await reader.ask('And b?')
  const changed = await reader.read(restored.revision)

  // Assert
  assert.deepEqual(
    restored.turns.map(({ question, blocks, sources }) => ({
      question,
      text: textOfBlocks(blocks),
      cited: sources.map(({ path, lines }) => [path, lines[0]!.label]),
    })),
    [
      {
        question: 'Where is a?',
        text: 'It is in src/a.ts.',
        cited: [['src/a.ts', '1']],
      },
    ],
  )
  assert.match(
    restored.turns[0]!.sources[0]!.lines[0]!.uri,
    /^vscode:\/\/laststance\.codebook\/source\?root=.*&path=src%2Fa\.ts&line=1&sha256=[a-f0-9]{64}$/,
  )
  assert.deepEqual(changed.turnIds, [1, 2])
  assert.deepEqual(
    changed.turns.map(({ question }) => question),
    ['And b?'],
  )
})

// Bug: a second tab could start a second question into the running answer.
test('a question asked while another one runs is told to wait; Stop ends the running one and Clear leaves nothing', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  const reader = wikiReaderClient((await wiki.open()).url)
  const started = await reader.post('api/ask', { question: 'Where is a?' })
  const running = await reader.read()

  // Act
  const second = await reader.post('api/ask', { question: 'Where is b?' })
  const waiting = reader.read(running.revision)
  await reader.post('api/stop', { turn: started.body.turn })
  const stopped = await waiting
  await reader.post('api/clear', {})
  const cleared = await reader.read()

  // Assert
  assert.deepEqual(started, { status: 202, body: { turn: 1 } })
  assert.equal(running.turns[0]!.phase, 'choosing-files')
  assert.deepEqual(second, {
    status: 409,
    body: {
      error:
        'Another question is being answered. Wait for its answer, or stop it.',
    },
  })
  assert.equal(stopped.turns[0]!.state, 'stopped')
  assert.equal(wiki.runs[0]!.run.signal.aborted, true)
  assert.deepEqual(
    { turnIds: cleared.turnIds, turns: cleared.turns },
    { turnIds: [], turns: [] },
  )
})

// Bug: a page of another site that learned the reader's address could stop or delete a conversation.
test('a page of another origin can neither stop nor clear the conversation', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  const { url } = await wiki.open()
  await wikiReaderClient(url).post('api/ask', { question: 'Where is a?' })

  // Act
  const statuses = await Promise.all(
    ['api/stop', 'api/clear'].map(async (route) => {
      const response = await fetch(new URL(route, url), {
        method: 'POST',
        headers: {
          Origin: 'https://other.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ turn: 1 }),
      })
      return response.status
    }),
  )

  // Assert
  assert.deepEqual(statuses, [403, 403])
  assert.equal(wiki.runs[0]!.run.signal.aborted, false)
  assert.equal((await wikiReaderClient(url).read()).turnIds.length, 1)
})

// Bug: an answer written before its file was excluded would tell the model, and the page, what the owner took out since.
test('after a file is excluded, the answer that read it and every later one are neither told to the model again nor shown, and the page does not name the file', async (context) => {
  // Arrange: the second answer names another file, and the model was told the first one when it wrote it.
  const wiki = await openWiki(context)
  const { url } = await wiki.open()
  const reader = wikiReaderClient(url)
  wiki.answerNext(answerFrom('src/a.ts', wiki.hashOf('src/a.ts')))
  await reader.ask('Where is the first?')
  wiki.answerNext(answerFrom('src/b.ts', wiki.hashOf('src/b.ts')))
  await reader.ask('Where is the second?')

  // Act: two more questions after the file is gone.
  await wiki.exclude(['src/a.ts'])
  for (const question of ['And why?', 'And then?']) {
    wiki.answerNext(answerFrom('src/b.ts', wiki.hashOf('src/b.ts')))
    await reader.ask(question)
  }
  const shown = await reader.read()

  // Assert: the new questions start anew, and are told of each other.
  assert.deepEqual(wiki.runs[2]!.paths, ['src/b.ts'])
  assert.deepEqual(
    wiki.runs.map(({ run }) =>
      run.earlierTurns.map(({ question }) => question),
    ),
    [[], ['Where is the first?'], [], ['And why?']],
  )
  assert.deepEqual(shown.turns[0], {
    id: 1,
    question: 'Where is the first?',
    state: 'done',
    blocks: [],
    sources: [],
    explainedIn: [],
    notes: [],
    gaps: [],
    basis: '',
    note: 'This answer was written from a file that this Wiki leaves out now, or after an answer that was, so it is not shown. Ask the question again.',
  })
  assert.deepEqual(
    shown.turns.map(({ blocks }) => textOfBlocks(blocks)),
    ['', '', 'It is in src/b.ts.', 'It is in src/b.ts.'],
  )
  assert.doesNotMatch(JSON.stringify(shown), /src\/a\.ts/)
})

// Bug: the twenty-first question pushed the answer from the excluded file out, and the page showed and the model was told all answers that could repeat it.
test('answers after one from an excluded file stay hidden and untold when that one is no longer kept', async (context) => {
  // Arrange: twenty answers, the first from the file that is excluded then.
  const wiki = await openWiki(context)
  const reader = wikiReaderClient((await wiki.open()).url)
  for (let index = 1; index <= 20; index++) {
    const path = index === 1 ? 'src/a.ts' : 'src/b.ts'
    wiki.answerNext(answerFrom(path, wiki.hashOf(path)))
    await reader.ask(`Question ${index}`)
  }
  await wiki.exclude(['src/a.ts'])

  // Act
  for (const question of ['Question 21', 'Question 22']) {
    wiki.answerNext(answerFrom('src/b.ts', wiki.hashOf('src/b.ts')))
    await reader.ask(question)
  }
  const shown = await reader.read()

  // Assert
  assert.equal(shown.turns.length, 20)
  assert.deepEqual(
    shown.turns
      .filter(({ blocks }) => blocks.length > 0)
      .map(({ question }) => question),
    ['Question 21', 'Question 22'],
  )
  assert.deepEqual(
    wiki.runs[21]!.run.earlierTurns.map(({ question }) => question),
    ['Question 21'],
  )
  assert.doesNotMatch(JSON.stringify(shown), /src\/a\.ts/)
})

// Bug: a page that was open while the Wiki was published anew kept an answer from a file the Wiki leaves out now, because it asks only for the turns that changed.
test('an open page gets an answer and those after it again, without their text, once the Wiki excludes or no longer includes its file, and back when the file returns', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  const reader = wikiReaderClient((await wiki.open()).url)
  wiki.answerNext(answerFrom('src/a.ts', wiki.hashOf('src/a.ts')))
  await reader.ask('Where is the first?')
  wiki.answerNext(answerFrom('src/b.ts', wiki.hashOf('src/b.ts')))
  await reader.ask('Where is the second?')
  const atFirst = await reader.read()
  /** The questions of an answer with the text the page shows for each. */
  const shownIn = ({ turns }: typeof atFirst): [string, string][] =>
    turns.map(({ question, blocks }) => [question, textOfBlocks(blocks)])

  // Act: each time the page asks what changed since it last asked.
  await wiki.exclude(['src/a.ts'])
  const afterExclusion = await reader.read(atFirst.revision)
  await wiki.include(['src/a.ts', 'src/b.ts'])
  const afterReturn = await reader.read(afterExclusion.revision)
  await wiki.include(['src/a.ts'])
  const afterOmission = await reader.read(afterReturn.revision)
  const withoutChange = await reader.read(afterOmission.revision)

  // Assert
  assert.deepEqual(shownIn(afterExclusion), [
    ['Where is the first?', ''],
    ['Where is the second?', ''],
  ])
  assert.deepEqual(shownIn(afterReturn), [
    ['Where is the first?', 'It is in src/a.ts.'],
    ['Where is the second?', 'It is in src/b.ts.'],
  ])
  assert.deepEqual(shownIn(afterOmission), [['Where is the second?', '']])
  assert.deepEqual(shownIn(withoutChange), [])
})

// Bug: a look at the conversation joined a read of the manifest that a page had begun before the publish, and an answer from a file taken out stayed until the publish after it.
test('an answer goes with the file a publish takes out, also when a page began to read the Wiki before that publish', async (context) => {
  // Arrange: the read of the manifest a page begins is held once it has the old text.
  const { startReader, holdNextRead, letItGoOn } = await createHoldingReader()
  const wiki = await openWiki(context, startReader)
  const { url } = await wiki.open()
  const reader = wikiReaderClient(url)
  wiki.answerNext(answerFrom('src/a.ts', wiki.hashOf('src/a.ts')))
  await reader.ask('Where is a?')
  const isHeld = holdNextRead()
  const page = fetch(url)
  await isHeld

  // Act: a look and a question while the page's read is still held.
  await wiki.exclude(['src/a.ts'])
  let look: Awaited<ReturnType<typeof reader.read>> | undefined
  try {
    void reader.read().then((answer) => {
      look = answer
    })
    await waitUntil(
      () => look !== undefined,
      'a look that reads the manifest by itself',
      6_000,
    )
    wiki.answerNext(answerFrom('src/b.ts', wiki.hashOf('src/b.ts')))
    await reader.ask('And why?')
  } finally {
    letItGoOn()
  }
  await (await page).text()

  // Assert
  assert.deepEqual(
    look?.turns.map(({ question, blocks }) => [question, textOfBlocks(blocks)]),
    [['Where is a?', '']],
  )
  assert.deepEqual(wiki.runs[1]!.paths, ['src/b.ts'])
  assert.deepEqual(wiki.runs[1]!.run.earlierTurns, [])
})

// Bug: a turn that came while the reader looked up which turns are hidden was sent without a look at its own files.
test('a page gets no turn that came while the reader judged the others', async (context) => {
  // Arrange: a page waits for the first answer, and the next read of the manifest is held.
  const { startReader, holdNextRead, letItGoOn } = await createHoldingReader()
  const wiki = await openWiki(context, startReader)
  const reader = wikiReaderClient((await wiki.open()).url)
  await reader.post('api/ask', { question: 'Where is b?' })
  const { revision } = await reader.read()
  const waits = context.mock.method(wiki.conversation, 'waitForChange')
  const waiting = reader.read(revision)
  await waitUntil(
    () => waits.mock.callCount() === 1,
    'the page to wait for the answer',
    6_000,
  )

  // Act: the file is excluded, the first question ends, and a second one that read the file comes while the turns are judged.
  await wiki.exclude(['src/a.ts'])
  const isHeld = holdNextRead()
  try {
    await reader.post('api/stop', { turn: 1 })
    await isHeld
    wiki.answerNext(answerFrom('src/a.ts', wiki.hashOf('src/a.ts')))
    await reader.post('api/ask', { question: 'Where is a?' })
    await waitUntil(
      () => wiki.runs[1]?.run.signal.aborted,
      'the end of the second question',
      6_000,
    )
  } finally {
    letItGoOn()
  }
  const { turns } = await waiting
  const next = await reader.read()

  // Assert
  assert.deepEqual(
    turns.map(({ question }) => question),
    ['Where is b?'],
  )
  assert.deepEqual(
    next.turns.map(({ question, blocks }) => [question, blocks.length]),
    [
      ['Where is b?', 0],
      ['Where is a?', 0],
    ],
  )
})

// Bug: a link that was turned to a file the Wiki leaves out kept its answer on the page until the next publish.
test('an answer goes when the file it read is a link that now leads to a file the Wiki leaves out', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  const reader = wikiReaderClient((await wiki.open()).url)
  wiki.answerNext(answerFrom('src/b.ts', wiki.hashOf('src/b.ts')))
  await reader.ask('Where is b?')
  const { revision } = await reader.read()

  // Act: no publish follows.
  const link = join(wiki.root, 'src', 'b.ts')
  await writeFile(join(wiki.root, '.env'), 'five\n')
  await rm(link)
  if (!(await createLinkIfAllowed(join(wiki.root, '.env'), link)))
    return context.skip(LINK_NOT_ALLOWED)
  const { turns } = await reader.read(revision)

  // Assert
  assert.deepEqual(
    turns.map(({ question, blocks }) => [question, textOfBlocks(blocks)]),
    [['Where is b?', '']],
  )
})

// Bug: a link in the page that a file or a model wrote would open anything; every link is made from a checked citation.
test('an answer without a citation says that it names no source line', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  const reader = wikiReaderClient((await wiki.open()).url)
  wiki.answerNext({
    ...answerFrom('src/a.ts', wiki.hashOf('src/a.ts')),
    citations: [],
  })

  // Act
  const turn = await reader.ask('What is unknown?')

  // Assert
  assert.deepEqual(turn.sources, [])
  assert.deepEqual(turn.notes, [
    'This answer names no source line. Check it before you rely on it.',
  ])
  assert.deepEqual(turn.gaps, ['Read in part: a.ts, 1 of 2 lines.'])
  assert.equal(turn.basis, 'what was not read')
})

// Bug: a turn that never ended kept a test asking until the whole suite was stopped, and nothing said what it waited for.
test('a test that waits for the end of a question that never ends is told so after its budget', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  const reader = wikiReaderClient((await wiki.open()).url, 200)
  await reader.post('api/ask', { question: 'Where is a?' })

  // Act / Assert
  await assert.rejects(
    reader.settled(),
    /Timed out waiting for the Wiki conversation to have no running question/,
  )
})

/** A page of a published Wiki with one section that cites a line of a file. */
const pageCiting = (path: string, label: string, cited: string): unknown => ({
  path,
  title: 'How it works',
  section: 'Basics',
  contentHtml: `<h2 id="part">${label}</h2><p><a href="vscode://laststance.codebook/source?path=${encodeURIComponent(cited)}&amp;line=1">here</a></p>`,
  sources: [{ path: cited, line: 1 }],
  outline: [{ id: 'part', label }],
})

// Protects: the way from an answer to the page that explains more, also for an answer that was given before the Wiki was updated. Fails when an answer names a section of the Wiki of before, or an unfinished one names any.
test('a finished answer names the section of the present Wiki that cites its lines, in the language of the Wiki, and a running or a stopped one names none', async (context) => {
  // Arrange
  const wiki = await openWiki(context)
  await wiki.publishPages(
    [
      pageCiting('index.html', 'Der Anfang', 'src/b.ts'),
      pageCiting('teile/a.html', 'Woher a kommt', 'src/a.ts'),
    ],
    'de',
  )
  const reader = wikiReaderClient((await wiki.open()).url)

  // Act
  await reader.post('api/ask', { question: 'What runs?' })
  const [runningTurn] = (await reader.read()).turns
  const { run } = wiki.runs[0]!
  run.onReading({ readSources: [], notSeen: WHOLE_READING.notSeen })
  run.onText('It is [[S1:1]]', {
    'S1:1': { path: 'src/a.ts', line: 1, sha256: wiki.hashOf('src/a.ts') },
  })
  await reader.post('api/stop', { turn: 1 })
  wiki.answerNext(answerFrom('src/a.ts', wiki.hashOf('src/a.ts')))
  const answered = await reader.ask('Where is a?')
  await wiki.publishPages([pageCiting('neu.html', 'Alles über a', 'src/a.ts')])
  const [stoppedTurn, afterUpdate] = (await reader.read()).turns

  // Assert
  assert.deepEqual(
    [runningTurn, stoppedTurn, answered, afterUpdate].map((turn) => ({
      state: turn?.state,
      explainedIn: turn?.explainedIn,
      language: turn?.explainedInLanguage,
    })),
    [
      { state: 'running', explainedIn: [], language: undefined },
      { state: 'stopped', explainedIn: [], language: undefined },
      {
        state: 'done',
        explainedIn: [
          {
            address: 'teile/a.html#part',
            label: 'How it works › Woher a kommt',
          },
        ],
        language: 'de',
      },
      {
        state: 'done',
        explainedIn: [
          { address: 'neu.html#part', label: 'How it works › Alles über a' },
        ],
        language: undefined,
      },
    ],
  )
})
