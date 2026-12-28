import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  WIKI_CLEAR_ROUTE,
  WIKI_CONVERSATION_ROUTE,
  WIKI_CONVERSATION_STYLE,
  WIKI_QUESTION_ROUTE,
  WIKI_QUESTION_WAITING_STATUS,
  WIKI_STOP_ROUTE,
} from '../constants'
import { startDeepWikiReader } from '../deepWikiReader'
import type { WikiAnswer } from '../utils/answerDeepWikiQuestion'
import { installWikiConversation } from '../utils/installWikiConversation'
import type { WikiTurn } from '../utils/storedWikiConversation'
import type { WikiTurnRun } from '../wikiConversation'

import {
  openFakeWikiPage,
  type FakeWikiPage,
  type FakeWikiPageLoad,
} from './utils/fakeWikiPage'
import { readServedWikiScript } from './utils/readServedWikiScript'
import { WHOLE_READING } from './utils/wholeReading'
import { wikiReaderClient } from './utils/wikiReaderClient'
import { writeMinimalWiki } from './utils/writeMinimalWiki'
import { writeWikiSources } from './utils/writeWikiSources'

/**
 * Reads the inline script at the end of a reader shell, the one of its question field, as a browser runs it: every CRLF and lone CR read as LF. Tests run from `dist/tests`.
 * @param pathFromExtension - The shell's path under `extension/`.
 * @returns The script's text between its tags.
 * @throws When the shell holds no inline script.
 * @example await shellScriptOf('skills/codebook/reader-shell.html')
 */
async function shellScriptOf(pathFromExtension: string): Promise<string> {
  const shell = (
    await readFile(join(__dirname, '..', '..', pathFromExtension), 'utf8')
  ).replace(/\r\n?/g, '\n')
  const script = [...shell.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(
    -1,
  )?.[1]
  if (script === undefined)
    throw new Error(`The shell ${pathFromExtension} holds no inline script.`)
  return script
}

/**
 * Reads the question status line of a fake page as assistive technology meets it: its role, its text, whether it is drawn, and whether a disclosure holds it.
 * @param page - The fake page.
 * @returns What the line is, or `'no question status line'` when the page has none.
 * @example questionStatusOf(page) // => { role: 'status/polite', text: '', isShown: true, isInADisclosure: false }
 */
function questionStatusOf(page: FakeWikiPage) {
  const line = page.find('[data-codebook-question-status]')
  return line
    ? {
        role: `${line.getAttribute('role')}/${line.getAttribute('aria-live')}`,
        text: line.textContent,
        isShown: page.isShown(line),
        isInADisclosure: line.closest('details') !== null,
      }
    : 'no question status line'
}

const ORDER_SOURCE =
  'import { save } from "./store"\n\nexport const order = save()\n'
/** The answer of most tests: one sentence and one cited line. */
const ORDER_ANSWER: WikiAnswer = {
  answer: 'The order is created in src/order.ts.',
  citations: [
    {
      mark: 'S1:3',
      path: 'src/order.ts',
      line: 3,
      sha256: 'a'.repeat(64),
      uri: 'unused',
    },
  ],
  ...WHOLE_READING,
}
/** The same answer from the version of the file that the served Wiki indexes. */
const INDEXED_ORDER_ANSWER: WikiAnswer = {
  ...ORDER_ANSWER,
  citations: ORDER_ANSWER.citations.map((citation) => ({
    ...citation,
    sha256: createHash('sha256').update(ORDER_SOURCE).digest('hex'),
  })),
}

/**
 * Serves a Wiki whose questions a test answers by hand.
 * @param context - The test, which closes the reader and removes the Wiki.
 * @returns The reader's address, the end of the reader, and `answer`, which answers the running question or lets it fail.
 */
async function serveAskedWiki(context: TestContext): Promise<{
  url: string
  close(): Promise<void>
  answer(result: WikiAnswer | { handoff: string } | Error): void
  answerAtOnce(result: WikiAnswer): void
  /** Publishes the Wiki without one file. */
  leaveOut(path: string): Promise<void>
  /** Publishes the Wiki with pages of one section each, in Japanese; each section cites this many lines of the file that {@link ORDER_ANSWER} cites. */
  publishSections(citedLines: Record<string, number>): Promise<void>
  /** Lets the model write: the whole text so far with its citations. */
  write(text: string, citations?: WikiTurn['citations']): void
}> {
  const { root, sources } = await writeWikiSources(context, {
    'src/order.ts': ORDER_SOURCE,
  })
  const { outputDirectory, manifestPath } = await writeMinimalWiki(root)
  const publish = (
    excludedPaths: string[],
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
        includedSources: sources,
      }),
    )
  await publish([])
  let settle:
    ((result: WikiAnswer | { handoff: string } | Error) => void) | undefined
  let readyAnswer: WikiAnswer | undefined
  let running: WikiTurnRun | undefined
  const reader = await startDeepWikiReader(
    outputDirectory,
    root,
    (_question, _sources, run) =>
      new Promise((resolve, reject) => {
        running = run
        if (readyAnswer) resolve(readyAnswer)
        settle = (result): void =>
          result instanceof Error ? reject(result) : resolve(result)
      }),
  )
  let isClosed = false
  const close = async (): Promise<void> => {
    if (isClosed) return
    isClosed = true
    await reader.close()
  }
  context.after(close)
  return {
    url: reader.url,
    close,
    answer(result): void {
      if (!settle) throw new Error('No question waits for an answer.')
      settle(result)
    },
    answerAtOnce(result): void {
      readyAnswer = result
    },
    leaveOut: (path): Promise<void> => publish([path]),
    publishSections: (citedLines): Promise<void> =>
      publish([], {
        language: 'ja',
        pages: Object.entries(citedLines).map(([address, count]) => {
          const [path, heading] = address.split('#')
          return {
            path,
            title: `ページ ${path}`,
            outline: heading ? [{ id: heading, label: `節 ${heading}` }] : [],
            contentHtml: [
              ...(heading ? [`<h2 id="${heading}">節</h2>`] : []),
              ...Array.from(
                { length: count },
                (_, index) =>
                  `<a href="vscode://laststance.codebook/source?path=src%2Forder.ts&amp;line=${index + 1}">行</a>`,
              ),
            ].join(''),
          }
        }),
      }),
    write(text, citations = {}): void {
      if (!running) throw new Error('No question runs.')
      running.onReading({ readSources: [], notSeen: WHOLE_READING.notSeen })
      running.onText(text, citations)
    },
  }
}

/** Installs the conversation in this process, on the elements the served script finds. */
const installInProcess: NonNullable<FakeWikiPageLoad['install']> = (window) => {
  const found = <Element>(selector: string): Element =>
    window.document.querySelector(selector) as Element
  installWikiConversation(window, {
    readerPrefix: '/w/fake-reader-token/',
    routes: {
      ask: WIKI_QUESTION_ROUTE,
      conversation: WIKI_CONVERSATION_ROUTE,
      stop: WIKI_STOP_ROUTE,
      clear: WIKI_CLEAR_ROUTE,
    },
    form: found('form'),
    field: found('textarea'),
    submit: found('button[type="submit"]'),
    status: found('[data-codebook-question-status]'),
    firstQuestionStatus: WIKI_QUESTION_WAITING_STATUS,
    styles: WIKI_CONVERSATION_STYLE,
    retryMs: 1_000,
    retryLimit: 2,
    idleMs: 15_000,
    explainedInLimit: 2,
  })
}

/** Opens a page of this build's shell over a served Wiki. */
const openPage = (
  readerUrl: string,
  load: FakeWikiPageLoad = {},
): Promise<FakeWikiPage> =>
  openFakeWikiPage(
    '',
    'current-shell',
    {},
    {
      composer: 'current-shell',
      readerUrl,
      install: installInProcess,
      ...load,
    },
  )

/** Opens a page whose question is taken by the reader while the test does something before the page hears of it. */
const openPageThatWaits = (
  readerUrl: string,
  whileTheReaderTakesIt: () => void,
): Promise<FakeWikiPage> =>
  openPage(readerUrl, {
    install: (window): void => {
      const fetchOfPage = window.fetch
      window.fetch = async (...request): Promise<Response> => {
        const response = await fetchOfPage(...request)
        if (String(request[0]).endsWith(WIKI_QUESTION_ROUTE))
          whileTheReaderTakesIt()
        return response
      }
      installInProcess(window)
    },
  })

const button = (page: FakeWikiPage): string | undefined =>
  page.find('.question-row')?.querySelector('button')?.textContent
const status = (page: FakeWikiPage): string | undefined =>
  page.find('[data-codebook-question-status]')?.textContent
const texts = (page: FakeWikiPage, selector: string): string[] =>
  page.body.querySelectorAll(selector).map((element) => element.textContent)

/** The page forms the reader serves a question from: a Wiki published before this build, with that shell's script, and one of this build, with the bundled shell's script. */
const SERVED_FORMS = [
  {
    published: 'by an older build',
    composer: 'published-before-the-question-status',
    shell: 'scripts/fixtures/reader-shell-0.2.29.0.txt',
  },
  {
    published: 'by this build',
    composer: 'current-shell',
    shell: 'skills/codebook/reader-shell.html',
  },
] as const

// Bug: a Wiki published by an older build kept its old answer box, which forgets each answer; and a status line that enters the page with its first text is not announced to a screen reader.
for (const form of SERVED_FORMS)
  test(`a question on a served Wiki published ${form.published} is announced from a status line that was there before, runs under Stop, and its answer stays above the field with a link to its line, while the old answer box stays hidden`, async (context) => {
    // Arrange: the page runs its shell's own script before the reader's.
    const wiki = await serveAskedWiki(context)
    const page = await openFakeWikiPage(
      `${await shellScriptOf(form.shell)}\n${await readServedWikiScript()}`,
      'current-shell',
      {},
      { composer: form.composer, readerUrl: wiki.url },
    )
    await page.until(() => page.find('.wiki-conversation-fold') !== undefined)
    const statusBefore = questionStatusOf(page)
    const isConversationShownBefore = page.isShown(
      page.find('.wiki-conversation'),
    )

    // Act
    const submission = await page.ask('Where is the order created?')
    const statusWhileAsking = questionStatusOf(page)
    await page.until(() => button(page) === 'Stop')
    const whileRunning = {
      question: texts(page, '.wiki-question'),
      state: texts(page, '.wiki-turn-state'),
      field: page.find('textarea')?.value,
    }
    wiki.answer(ORDER_ANSWER)
    await page.until(() => button(page) === 'Ask Codebook')

    // Assert
    assert.deepEqual(
      {
        submission,
        statusBefore,
        isConversationShownBefore,
        statusWhileAsking,
      },
      {
        submission: { wasSubmissionPrevented: true },
        statusBefore: {
          role: 'status/polite',
          text: '',
          isShown: true,
          isInADisclosure: false,
        },
        isConversationShownBefore: false,
        statusWhileAsking: {
          role: 'status/polite',
          text: 'Asking the editor model… The editor may first ask you to allow Codebook to use it; answer there.',
          isShown: true,
          isInADisclosure: false,
        },
      },
    )
    assert.deepEqual(whileRunning, {
      question: ['Where is the order created?'],
      state: ['Choosing files… 0 s'],
      field: '',
    })
    assert.deepEqual(texts(page, '.wiki-answer'), [
      'The order is created in src/order.ts.',
    ])
    assert.deepEqual(texts(page, '.wiki-sources'), ['src/order.ts:3'])
    assert.match(
      page.find('.wiki-sources')?.querySelector('a')?.getAttribute('href') ??
        '',
      /^vscode:\/\/laststance\.codebook\/source\?.*line=3&sha256=a{64}$/,
    )
    assert.equal(status(page), 'Answer ready, 1 source.')
    assert.equal(page.isShown(page.find('.qa-answer')), false)
    assert.equal(
      page.body.querySelectorAll('[data-codebook-question-status]').length,
      1,
    )
  })

// Value: protects=a screen reader user who asks a question on a Wiki page opened from disk: the shell's script writes its offline sentence into the question status line, in the page and empty before the question, and opens no empty answer disclosure; fails_when=the shell's script shows its hidden, closed answer disclosure and writes the offline sentence into the answer region in the same handler, so the sentence is not announced; why_new=D2 (the shell's half); seam=openFakeWikiPage with the bundled shell's script alone (no reader serves the page), the current shell's composer; no_claim=what a given screen reader announces
test('a question asked on a Wiki page opened from disk tells the offline sentence from the shell’s status line, which was in the page, drawn and empty, before the question, and opens no empty answer', async () => {
  // Arrange: no reader serves the page, so only the shell's own script runs.
  const page = await openFakeWikiPage(
    await shellScriptOf('skills/codebook/reader-shell.html'),
    'current-shell',
    {},
    { composer: 'current-shell' },
  )
  const statusBeforeTheQuestion = questionStatusOf(page)

  // Act
  const submission = await page.ask('Where is the order created?')

  // Assert
  assert.deepEqual(
    {
      submission,
      statusBeforeTheQuestion,
      statusAfterTheQuestion: questionStatusOf(page),
      isAnswerDisclosureShown: page.isShown(page.find('#qa-response')),
    },
    {
      submission: { wasSubmissionPrevented: true },
      statusBeforeTheQuestion: {
        role: 'status/polite',
        text: '',
        isShown: true,
        isInADisclosure: false,
      },
      statusAfterTheQuestion: {
        role: 'status/polite',
        text: 'Open this Wiki through Codebook: Open LLM Wiki in Browser to connect the editor model.',
        isShown: true,
        isInADisclosure: false,
      },
      isAnswerDisclosureShown: false,
    },
  )
})

// Bug: an answer that was complete before the page looked left "Asking the editor model…" under the field.
test('an answer that comes at once ends the sentence that said the model is asked', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  wiki.answerAtOnce(ORDER_ANSWER)
  const page = await openPage(wiki.url)

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-sources').length > 0)

  // Assert
  assert.equal(status(page), 'Answer ready, 1 source.')
  assert.equal(button(page), 'Ask Codebook')
})

// Bug: opening another chapter stopped the answer and forgot the questions before.
test('another chapter shows the same questions, goes on with the running one, and stops it there', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const firstChapter = await openPage(wiki.url)
  await firstChapter.ask('Where is the order created?')
  await firstChapter.until(() => button(firstChapter) === 'Stop')
  wiki.answer(ORDER_ANSWER)
  await firstChapter.until(() => button(firstChapter) === 'Ask Codebook')
  await firstChapter.ask('And why?')
  await firstChapter.until(() => button(firstChapter) === 'Stop')

  // Act
  const secondChapter = await openPage(wiki.url)
  await secondChapter.until(() => button(secondChapter) === 'Stop')
  const questions = texts(secondChapter, '.wiki-question')
  const announcedOnLoad = status(secondChapter)
  await secondChapter.click(
    secondChapter.find('.question-row')?.querySelector('button') ?? undefined,
  )
  await secondChapter.until(() => button(secondChapter) === 'Ask Codebook')

  // Assert
  assert.deepEqual(questions, ['Where is the order created?', 'And why?'])
  assert.equal(announcedOnLoad, '')
  assert.deepEqual(texts(secondChapter, '.wiki-turn-state'), ['', 'Stopped.'])
  assert.equal(status(secondChapter), 'Stopped.')
  await firstChapter.until(() => button(firstChapter) === 'Ask Codebook')
  assert.deepEqual(texts(firstChapter, '.wiki-turn-state'), ['', 'Stopped.'])
})

// Bug: a model that failed cost the learner the question they had typed.
test('a question that is not answered says why and goes back into the empty field, and one that is refused never leaves it', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')

  // Act
  wiki.answer(new Error('The editor model is unavailable.'))
  await page.until(() => button(page) === 'Ask Codebook')
  const afterFailure = {
    field: page.find('textarea')?.value,
    state: texts(page, '.wiki-turn-state'),
    status: status(page),
  }
  await page.ask('x'.repeat(2_001))
  await page.until(() => status(page) === 'Enter a shorter Wiki question.')

  // Assert
  assert.deepEqual(afterFailure, {
    field: 'Where is the order created?',
    state: ['Not answered: The editor model is unavailable.'],
    status: 'Not answered: The editor model is unavailable.',
  })
  assert.equal(page.find('textarea')?.value.length, 2_001)
  assert.equal(texts(page, '.wiki-question').length, 1)
})

// Bug: a question handed to the editor's chat left no trace on the page, which seemed to have lost it.
test('a question the editor’s chat takes stays on the page with the sentence that says where it waits', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  const handoff =
    'Your question is ready in Devin Local. Press Enter there. The answer appears in that chat, not on this page.'

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')
  wiki.answer({ handoff })
  await page.until(() => button(page) === 'Ask Codebook')

  // Assert
  assert.deepEqual(texts(page, '.wiki-question'), [
    'Where is the order created?',
  ])
  assert.deepEqual(texts(page, '.wiki-turn-state'), [handoff])
  assert.deepEqual(texts(page, '.wiki-notes'), [''])
  assert.equal(status(page), handoff)
  assert.equal(page.find('textarea')?.value, '')
})

// Bug: Clear that only emptied the page brought the turns back at the next chapter.
test('Clear conversation leaves nothing on the page or on the next one and puts the focus in the field', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')

  // Act: also the running question goes.
  await page.click(page.find('.wiki-conversation-clear'))
  await page.until(() => status(page) === 'Conversation cleared.')
  const nextPage = await openPage(wiki.url)
  // The next page shows a question asked after it has read the conversation, and none of before.
  await nextPage.ask('Which one runs?')
  await nextPage.until(() => button(nextPage) === 'Stop')

  // Assert
  assert.equal(page.isShown(page.find('.wiki-conversation')), false)
  assert.deepEqual(texts(page, '.wiki-question'), [])
  assert.equal(button(page), 'Ask Codebook')
  assert.equal(page.find('textarea')?.focusCount, 1)
  assert.deepEqual(texts(nextPage, '.wiki-question'), ['Which one runs?'])
  assert.equal(
    page.find('.composer')?.hasAttribute('data-codebook-has-turns'),
    false,
  )
})

// Bug: a learner who folds the conversation to read had to fold it again in every chapter.
test('a folded conversation stays folded in the next chapter of the tab, and a new question opens it', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const sessionStorage = new Map<string, string>()
  const page = await openPage(wiki.url, { sessionStorage })
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')
  wiki.answer(ORDER_ANSWER)
  await page.until(() => button(page) === 'Ask Codebook')

  // Act
  await page.click(page.find('.wiki-conversation-fold'))
  const nextChapter = await openPage(wiki.url, { sessionStorage })
  await nextChapter.until(
    () => texts(nextChapter, '.wiki-question').length === 1,
  )
  const inNextChapter = {
    isListShown: nextChapter.isShown(nextChapter.find('.wiki-turns')),
    fold: texts(nextChapter, '.wiki-conversation-fold'),
    isExpanded: nextChapter
      .find('.wiki-conversation-fold')
      ?.getAttribute('aria-expanded'),
  }
  await nextChapter.ask('And why?')
  await nextChapter.until(() => button(nextChapter) === 'Stop')

  // Assert
  assert.deepEqual(inNextChapter, {
    isListShown: false,
    fold: ['Conversation · 1 question'],
    isExpanded: 'false',
  })
  assert.equal(nextChapter.isShown(nextChapter.find('.wiki-turns')), true)
})

// Bug: a page whose editor was closed showed a question that ran for ever.
test('a page whose reader went says so at the running question and at the next one, and gives the button back', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')
  const gone =
    'Codebook does not answer. Run Codebook: Open LLM Wiki in Browser in your editor to go on.'

  // Act: the page asks twice more, a second apart, before it gives up.
  await wiki.close()
  await page.until(() => page.pendingTimerCount() > 0)
  for (let second = 0; second < 6; second++) {
    await page.advance(1_000)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await page.until(() => button(page) === 'Ask Codebook')
  const stateAfterwards = texts(page, '.wiki-turn-state')
  await page.ask('And why?')
  await page.until(() => status(page) === gone)

  // Assert
  assert.deepEqual(stateAfterwards, [gone])
  assert.equal(page.find('textarea')?.value, 'And why?')
})

// Bug: the seconds of a running question stood still, so a slow model looked like a stuck page.
test('a running question counts its seconds without announcing them, and says when the files are chosen', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')
  const announced = status(page)

  // Act
  await page.advance(12_000)

  // Assert
  assert.deepEqual(texts(page, '.wiki-turn-state'), ['Choosing files… 12 s'])
  assert.equal(status(page), announced)
  assert.equal(page.find('.wiki-turn-state')?.closest('[role="status"]'), null)
})

// Bug: a slow model left the page empty for minutes, and a text drawn anew at every chunk lost the learner's place and selection.
test('an answer is drawn while it is written, block by block, and what stands already keeps its place', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  const cited = {
    'S1:3': { path: 'src/order.ts', line: 3, sha256: 'a'.repeat(64) },
  }
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')

  // Act
  wiki.write('In **one** place [[S1:3]].\n\n1. It reads', cited)
  await page.until(() => texts(page, 'li').includes('It reads'))
  const firstBlock = page.find('.wiki-answer')?.children[0]
  const whileWriting = {
    state: texts(page, '.wiki-turn-state'),
    strong: texts(page, 'strong'),
    chip: page.find('.wiki-chip')?.getAttribute('title'),
    status: status(page),
  }
  wiki.answer({
    ...ORDER_ANSWER,
    answer:
      'In **one** place [[S1:3]].\n\n1. It reads\n2. It `saves`\n\n> *Old*\n\n### Why\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nsave()\n```',
  })
  await page.until(() => button(page) === 'Ask Codebook')

  // Assert
  assert.deepEqual(whileWriting, {
    state: ['Answering… 0 s'],
    strong: ['one'],
    chip: 'src/order.ts:3',
    status:
      'Asking the editor model… The editor may first ask you to allow Codebook to use it; answer there.',
  })
  const answer = page.find('.wiki-answer')
  assert.deepEqual(
    answer?.children.map((element) => element.tagName),
    ['p', 'ol', 'blockquote', 'h6', 'table', 'pre'],
  )
  assert.equal(answer?.children[0], firstBlock)
  assert.deepEqual(texts(page, 'code'), ['saves', 'save()'])
  assert.deepEqual(texts(page, 'em'), ['Old'])
  assert.deepEqual(texts(page, 'tr'), ['ab', '12'])
  assert.equal(page.find('ol')?.getAttribute('start'), '1')
  assert.equal(status(page), 'Answer ready, 1 source.')
})

// Bug: an answer that grew pulled a learner who had scrolled up back to its end.
test('the list follows a growing answer only for a learner who was at its end, and never past the question', async (context) => {
  // Arrange: a list of 100 px that shows the end of 300 px; the question stands at 180 px.
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')
  const list = page.find('.wiki-turns')!
  const question = page.find('.wiki-turn')!
  Object.assign(list, { scrollHeight: 300, clientHeight: 100, scrollTop: 200 })
  question.offsetTop = 180

  // Act
  list.scrollTop = 200
  wiki.write('One.')
  await page.until(() => texts(page, 'p').includes('One.'))
  const afterFollowing = list.scrollTop
  list.scrollTop = 40
  wiki.write('One.\n\nTwo.')
  await page.until(() => texts(page, 'p').includes('Two.'))

  // Assert
  assert.equal(afterFollowing, 180)
  assert.equal(list.scrollTop, 40)
})

// Bug: every fifteen seconds a learner who read the end of a long answer was moved back to its beginning.
test('a look that finds nothing new leaves the learner at the place where they read', async (context) => {
  // Arrange: a list of 100 px that shows the end of 300 px; the question stands at 5 px.
  const wiki = await serveAskedWiki(context)
  wiki.answerAtOnce(ORDER_ANSWER)
  const page = await openPage(wiki.url)
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-sources').length > 0)
  await page.until(() => page.pendingTimerCount() > 0)
  const list = page.find('.wiki-turns')!
  page.find('.wiki-turn')!.offsetTop = 5
  Object.assign(list, { scrollHeight: 300, clientHeight: 100, scrollTop: 200 })
  const looks = (): number =>
    page.reader.requests.filter((route) => route.startsWith('api/conversation'))
      .length
  const looksBefore = looks()

  // Act
  await page.advance(15_000)
  await page.until(() => looks() > looksBefore && page.pendingTimerCount() > 0)

  // Assert
  assert.equal(list.scrollTop, 200)
})

// Bug: a second tab kept the turns it loaded with until it was reloaded.
test('a tab that gets the focus shows what another tab asked meanwhile', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)
  await page.until(() => page.find('.wiki-conversation-fold') !== undefined)
  const otherTab = wikiReaderClient(wiki.url)
  await otherTab.post('api/ask', { question: 'Asked elsewhere?' })
  wiki.answer(ORDER_ANSWER)
  await otherTab.settled()

  // Act
  await page.focusWindow()
  await page.until(() => texts(page, '.wiki-question').length > 0)

  // Assert
  assert.deepEqual(texts(page, '.wiki-question'), ['Asked elsewhere?'])
})

// Bug: what a learner typed while the reader took their question was deleted with it.
test('a question typed while the reader takes the one before stays in the field', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page: FakeWikiPage = await openPageThatWaits(wiki.url, () => {
    page.find('textarea')!.value = 'And who calls it?'
  })

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')

  // Assert
  assert.equal(page.find('textarea')?.value, 'And who calls it?')
  assert.deepEqual(texts(page, '.wiki-question'), [
    'Where is the order created?',
  ])
})

// Bug: an editor that closed right after it took a question left an empty field under "Asking the editor model…" for ever.
test('a reader that goes before it shows the question it took is reported, and the question is back in the field', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page: FakeWikiPage = await openPageThatWaits(wiki.url, () => {
    page.reader.isDown = true
  })

  // Act: the page asks twice more, a second apart, before it gives up.
  await page.ask('Where is the order created?')
  await page.until(() => page.pendingTimerCount() > 0)
  await page.advance(3_000)

  // Assert
  assert.equal(
    status(page),
    'Codebook does not answer. Run Codebook: Open LLM Wiki in Browser in your editor to go on.',
  )
  assert.equal(page.find('textarea')?.value, 'Where is the order created?')
  assert.equal(button(page), 'Ask Codebook')
})

// Bug: a tab left open showed an answer from a file the Wiki leaves out by now until it was used again.
// Bug: a list of files that the links in the answer name already, and the files read in part, took as many words under each answer as a third of the answer.
test('under an answer stands one line for its sources and for what was not read, which opens both, while a warning stands there without a press', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  wiki.answerAtOnce({
    ...ORDER_ANSWER,
    readSources: [
      {
        path: 'src/order.ts',
        sha256: 'a'.repeat(64),
        shown: 320,
        total: 900,
      },
    ],
    notSeen: {
      names: ['LIMIT'],
      withheldNames: [],
      changedPaths: ['src/store.ts'],
      droppedMarks: 0,
    },
  })
  const page = await openPage(wiki.url)

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-sources').length > 0)

  // Assert
  const line = page.find('.wiki-basis')?.querySelector('summary') ?? undefined
  assert.equal(line?.textContent, '1 source · what was not read')
  assert.equal(page.isShown(line), true)
  assert.equal(page.isShown(page.find('.wiki-sources')), false)
  assert.equal(page.isShown(page.find('.wiki-gaps')), false)
  assert.deepEqual(texts(page, '.wiki-notes'), [
    'Not read, because it changed after this Wiki was made: src/store.ts. Update LLM Wiki before you rely on this answer.',
  ])
  assert.deepEqual(texts(page, '.wiki-gaps'), [
    'Read in part: order.ts, 320 of 900 lines.No definition read for: LIMIT.',
  ])
})

test('an answer from whole files names its sources alone, and one without an answer shows no line for them', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  const page = await openPage(wiki.url)

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => button(page) === 'Stop')
  const whileRunning = page.isShown(page.find('.wiki-basis'))
  wiki.answer(ORDER_ANSWER)
  await page.until(() => button(page) === 'Ask Codebook')

  // Assert
  assert.equal(whileRunning, false)
  assert.equal(
    page.find('.wiki-basis')?.querySelector('summary')?.textContent,
    '1 source',
  )
})

test('an open tab takes an answer away within fifteen seconds after the Wiki leaves its file out', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  wiki.answerAtOnce(ORDER_ANSWER)
  const page = await openPage(wiki.url)
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-sources').length > 0)
  await page.until(() => page.pendingTimerCount() > 0)

  // Act
  await wiki.leaveOut('src/order.ts')
  await page.advance(15_000)
  await page.until(() => texts(page, '.wiki-answer')[0] === '')

  // Assert
  assert.deepEqual(texts(page, '.wiki-turn-state'), [
    'This answer was written from a file that this Wiki leaves out now, or after an answer that was, so it is not shown. Ask the question again.',
  ])
  assert.deepEqual(texts(page, '.wiki-sources'), [''])
})

/** Reads what an answer says of the Wiki's sections: its words, and each link with its address and its language. */
function explainedOn(page: FakeWikiPage) {
  const line = page.find('.wiki-explained')
  return {
    text: line?.textContent,
    links: line
      ?.querySelectorAll('a')
      .map((link) => [link.getAttribute('href'), link.getAttribute('lang')]),
  }
}

// Protects: the way from an answer to the chapter that explains more. Fails when the links lead out of this reader, when more than two stand there, or when the names are declared as English.
test('below a finished answer stand links to the two sections that cite most of its lines, in the language of the Wiki', async (context) => {
  // Arrange
  const wiki = await serveAskedWiki(context)
  await wiki.publishSections({
    'one.html#a': 1,
    'three.html#b': 3,
    'two parts.html': 2,
  })
  wiki.answerAtOnce(INDEXED_ORDER_ANSWER)
  const page = await openPage(wiki.url)

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-explained').some(Boolean))

  // Assert
  assert.deepEqual(explainedOn(page), {
    text: 'Explained in: ページ three.html › 節 b · ページ two parts.html',
    links: [
      ['/w/fake-reader-token/three.html#b', 'ja'],
      ['/w/fake-reader-token/two%20parts.html', 'ja'],
    ],
  })
})

// Protects: a reader who asks about what they read. Fails when the first link leads to the place where they are.
test('the section the reader has open is not named when there is another one, and is named when it is the only one', async (context) => {
  // Arrange: the overview has two sections; the first one has reached the upper edge of the article, the second one stands below it.
  const wiki = await serveAskedWiki(context)
  wiki.answerAtOnce(INDEXED_ORDER_ANSWER)
  const openOverview = async (): Promise<FakeWikiPage> => {
    const page = await openPage(wiki.url, {
      articleHeadingIds: ['open', 'below'],
    })
    page.find('.wiki-article')!.top = 60
    page.find('#open')!.top = 76
    page.find('#below')!.top = 300
    return page
  }
  await wiki.publishSections({
    'index.html#open': 3,
    'index.html#below': 2,
    'other.html#open': 1,
  })

  // Act
  const page = await openOverview()
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-explained').some(Boolean))
  await wiki.publishSections({ 'index.html#open': 3 })
  const later = await openOverview()
  await later.until(() => texts(later, '.wiki-explained').some(Boolean))

  // Assert
  assert.equal(
    explainedOn(page).text,
    'Explained in: ページ index.html › 節 below · ページ other.html › 節 open',
  )
  assert.equal(
    explainedOn(later).text,
    'Explained in: ページ index.html › 節 open',
  )
})

// Protects: a reader who opens a page and asks at once. Fails when the first link leads to the section that already stands below the title, or when one that begins out of sight is left out.
test('at the top of a page the section that begins in the upper half of the window counts as open, and one that begins lower is named', async (context) => {
  // Arrange: a window of 800 px whose article begins at 60 px and is not scrolled.
  const wiki = await serveAskedWiki(context)
  await wiki.publishSections({ 'index.html#first': 3, 'other.html#a': 2 })
  wiki.answerAtOnce(INDEXED_ORDER_ANSWER)
  const openAtTheTop = async (
    firstHeadingTop: number,
  ): Promise<FakeWikiPage> => {
    const page = await openPage(wiki.url, { articleHeadingIds: ['first'] })
    page.find('.wiki-article')!.top = 60
    page.find('#first')!.top = firstHeadingTop
    return page
  }

  // Act
  const inSight = await openAtTheTop(180)
  await inSight.ask('Where is the order created?')
  await inSight.until(() => texts(inSight, '.wiki-explained').some(Boolean))
  const outOfSight = await openAtTheTop(700)
  await outOfSight.until(() =>
    texts(outOfSight, '.wiki-explained').some(Boolean),
  )

  // Assert
  assert.equal(
    explainedOn(inSight).text,
    'Explained in: ページ other.html › 節 a',
  )
  assert.equal(
    explainedOn(outOfSight).text,
    'Explained in: ページ index.html › 節 first · ページ other.html › 節 a',
  )
})

test('an answer whose lines no section of the Wiki cites says nothing of a section', async (context) => {
  // Arrange: the Wiki cites the file in its present version, the answer an earlier one.
  const wiki = await serveAskedWiki(context)
  await wiki.publishSections({ 'one.html#a': 3 })
  wiki.answerAtOnce(ORDER_ANSWER)
  const page = await openPage(wiki.url)

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-sources').length > 0)

  // Assert
  assert.deepEqual(explainedOn(page), { text: '', links: [] })
})

// Protects: a reader who scrolled to a small heading inside a section. Fails when that heading, which the list "On this page" does not name, counts as the open section, so the first link leads to where they already are.
test('a heading that the list of the page does not name belongs to the section the reader has open', async (context) => {
  // Arrange: both headings have scrolled past the upper edge; the second one is not in the list.
  const wiki = await serveAskedWiki(context)
  await wiki.publishSections({ 'index.html#start': 3, 'other.html#a': 2 })
  wiki.answerAtOnce(INDEXED_ORDER_ANSWER)
  const page = await openPage(wiki.url, {
    articleHeadingIds: ['start', 'detail'],
    headingIdsOutsideTheOutline: ['detail'],
  })
  page.find('.wiki-article')!.top = 60
  page.find('#start')!.top = -200
  page.find('#detail')!.top = 40

  // Act
  await page.ask('Where is the order created?')
  await page.until(() => texts(page, '.wiki-explained').some(Boolean))

  // Assert
  assert.equal(explainedOn(page).text, 'Explained in: ページ other.html › 節 a')
})
