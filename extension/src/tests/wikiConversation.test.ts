import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hiddenWikiTurns } from '../utils/hiddenWikiTurns'
import { pathsOfWikiTurn, type WikiTurn } from '../utils/storedWikiConversation'
import {
  createWikiConversation,
  createWikiConversations,
  type WikiConversation,
  type WikiTurnResult,
  type WikiTurnRun,
} from '../wikiConversation'

/** An answer whose text is all a test reads. */
const answered = (text: string): WikiTurnResult => ({
  text,
  citations: {
    'S1:3': { path: 'src/a.ts', line: 3, sha256: 'a'.repeat(64) },
  },
  readSources: [
    { path: 'src/a.ts', sha256: 'a'.repeat(64), shown: 3, total: 3 },
  ],
  notSeen: {
    names: [],
    withheldNames: [],
    changedPaths: [],
    droppedMarks: 0,
  },
})

/** The editor's workspace storage as a restart leaves it: what was stored, as JSON. */
function createWorkspaceStorage(): {
  get(key: string): unknown
  update(key: string, value: unknown): Promise<void>
  keys(): string[]
} {
  const stored = new Map<string, string>()
  return {
    get(key): unknown {
      const value = stored.get(key)
      return value === undefined ? undefined : JSON.parse(value)
    },
    async update(key, value): Promise<void> {
      if (value === undefined) stored.delete(key)
      else stored.set(key, JSON.stringify(value))
    },
    keys: () => [...stored.keys()],
  }
}

/** Asks a question whose answer a test gives, or withholds, by hand. */
function askHeld(
  conversation: WikiConversation,
  question: string,
): {
  id: number | undefined
  run: WikiTurnRun
  answer(result: WikiTurnResult): Promise<void>
  fail(error: Error): Promise<void>
} {
  let resolve: (result: WikiTurnResult) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<WikiTurnResult>(
    (resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    },
  )
  let run: WikiTurnRun | undefined
  const id = conversation.ask(question, (started) => {
    run = started
    return promise
  })
  if (!run) throw new Error('The conversation did not start the question.')
  const settle = (): Promise<void> =>
    new Promise((resolveSettled) => setImmediate(resolveSettled))
  return {
    id,
    run,
    answer(result): Promise<void> {
      resolve(result)
      return settle()
    },
    fail(error): Promise<void> {
      reject(error)
      return settle()
    },
  }
}

const turnsOf = (conversation: WikiConversation): WikiTurn[] =>
  conversation.read().turns.map(({ turn }) => turn)

// Bug: the page forgot every answer when it was left, so a learner lost what they had read an hour before.
test('a Wiki’s questions and answers are there again after an editor restart, and nothing is left of them after Clear, in this window or the next', async () => {
  // Arrange
  const storage = createWorkspaceStorage()
  const firstWindow = createWikiConversations(() => storage)
  await askHeld(
    firstWindow('/repo', '/repo/wiki'),
    'Where is it saved?',
  ).answer(answered('In src/a.ts.'))
  askHeld(firstWindow('/repo', '/repo/wiki'), 'Which one runs?')

  // Act: the editor restarts while the second question runs.
  const secondWindow = createWikiConversations(() => storage)
  const restored = turnsOf(secondWindow('/repo', '/repo/wiki'))
  const ofAnotherWiki = turnsOf(secondWindow('/repo', '/other/wiki'))
  secondWindow('/repo', '/repo/wiki').clear()
  const thirdWindow = createWikiConversations(() => storage)

  // Assert
  assert.deepEqual(
    restored.map(({ id, question, state, text }) => [
      id,
      question,
      state,
      text,
    ]),
    [
      [1, 'Where is it saved?', 'done', 'In src/a.ts.'],
      [2, 'Which one runs?', 'stopped', ''],
    ],
  )
  assert.equal(restored[0]!.citations['S1:3']?.line, 3)
  assert.deepEqual(ofAnotherWiki, [])
  assert.deepEqual(turnsOf(secondWindow('/repo', '/repo/wiki')), [])
  assert.deepEqual(turnsOf(thirdWindow('/repo', '/repo/wiki')), [])
  assert.deepEqual(storage.keys(), [])
})

// Bug: two repositories set to one output folder shared a conversation, and a question about one told the model the answers about the other.
test('two projects with the same output folder have a conversation each, also after an editor restart', async () => {
  // Arrange
  const storage = createWorkspaceStorage()
  const conversations = createWikiConversations(() => storage)

  // Act
  await askHeld(conversations('/one', '/shared/wiki'), 'Of one?').answer(
    answered('Yes.'),
  )
  await askHeld(conversations('/two', '/shared/wiki'), 'Of two?').answer(
    answered('Yes.'),
  )
  const restored = createWikiConversations(() => storage)

  // Assert
  assert.deepEqual(
    ['/one', '/two'].map((root) =>
      turnsOf(restored(root, '/shared/wiki')).map(({ question }) => question),
    ),
    [['Of one?'], ['Of two?']],
  )
})

// Bug: after an editor restart the next question went to another model than the one the learner had picked, though the choice holds until Clear conversation.
test('the model a learner picked for a conversation is there after an editor restart, and gone after Clear', async () => {
  // Arrange
  const storage = createWorkspaceStorage()
  const conversation = createWikiConversations(() => storage)(
    '/repo',
    '/repo/wiki',
  )
  const first = askHeld(conversation, 'Where is it saved?')
  conversation.model = { vendor: 'copilot', id: 'mai-code-2' }
  await first.answer(answered('In src/a.ts.'))

  // Act
  const restored = createWikiConversations(() => storage)('/repo', '/repo/wiki')
  const modelAfterRestart = restored.model
  restored.clear()
  const afterClear = createWikiConversations(() => storage)(
    '/repo',
    '/repo/wiki',
  )

  // Assert
  assert.deepEqual(modelAfterRestart, { vendor: 'copilot', id: 'mai-code-2' })
  assert.equal(turnsOf(restored).length, 0)
  assert.equal(restored.model, undefined)
  assert.equal(afterClear.model, undefined)
})

// Bug: a stored turn of another form (a newer Codebook, a damaged file) would keep the whole Wiki from opening.
test('a stored turn that cannot be read is left out, and the others stay', () => {
  // Arrange
  const storage = createWorkspaceStorage()
  const conversation = createWikiConversations(() => storage)(
    '/repo',
    '/repo/wiki',
  )
  void askHeld(conversation, 'Where is it saved?')
  const [key] = storage.keys()
  const { turns } = storage.get(key!) as { turns: WikiTurn[] }
  void storage.update(key!, {
    turns: [{ id: 'x' }, { ...turns[0], state: 'done' }, 7],
    model: 'unknown',
  })

  // Act
  const restored = createWikiConversations(() => storage)('/repo', '/repo/wiki')

  // Assert
  assert.deepEqual(
    turnsOf(restored).map(({ question }) => question),
    ['Where is it saved?'],
  )
})

// Bug: a conversation without a bound filled the editor's storage.
test('a conversation keeps its newest twenty questions within half a megabyte', async () => {
  // Arrange
  const many = createWikiConversation()
  const long = createWikiConversation()

  // Act
  for (let index = 1; index <= 22; index++)
    await askHeld(many, `Question ${index}`).answer(answered('Yes.'))
  for (let index = 1; index <= 4; index++)
    await askHeld(long, `Question ${index}`).answer(
      answered('x'.repeat(200_000)),
    )

  // Assert
  assert.equal(turnsOf(many).length, 20)
  assert.equal(turnsOf(many)[0]!.question, 'Question 3')
  assert.deepEqual(
    turnsOf(long).map(({ question }) => question),
    ['Question 3', 'Question 4'],
  )
})

// Bug: one answer whose excerpt ids stood for long paths took more than the half megabyte a conversation may keep, and pushed all others out.
test('an answer that alone is over the limit is cut, and its citations go with their marks', async () => {
  // Arrange
  const storage = createWorkspaceStorage()
  const conversation = createWikiConversations(() => storage)(
    '/repo',
    '/repo/wiki',
  )

  // Act
  await askHeld(conversation, 'Where is it saved?').answer(
    answered(`It is there [[S1:3]].${' src/a.ts'.repeat(80_000)} [[S1:4]]`),
  )

  // Assert
  const [turn] = turnsOf(
    createWikiConversations(() => storage)('/repo', '/repo/wiki'),
  )
  assert.ok(Buffer.byteLength(JSON.stringify(turn)) <= 524_288)
  assert.match(turn!.text, /^It is there \[\[S1:3\]\]\. src\/a\.ts/)
  assert.deepEqual(Object.keys(turn!.citations), ['S1:3'])
})

// Bug: a page that was answered before the question, and closed right after it was asked, counted as one that shows the question.
test('a page that was answered before a question was asked does not count as one that shows it', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const conversation = createWikiConversation()
  await conversation.waitForChange(0, new AbortController().signal)

  // Act
  const { run } = askHeld(conversation, 'Where is it?')
  const isWatched = run.isWatched()
  await new Promise((resolve) => setImmediate(resolve))
  context.mock.timers.tick(1_000)

  // Assert
  assert.equal(await isWatched, false)
})

// Bug: when the answer from an excluded file was the oldest and left the conversation, all answers that could repeat it were shown and told again.
for (const { limit, length, questions, kept } of [
  { limit: 'twenty questions', length: 10, questions: 21, kept: 20 },
  { limit: 'half a megabyte', length: 200_000, questions: 4, kept: 2 },
])
  test(`answers after one from a file that is left out stay hidden when that one leaves a conversation of ${limit}, also after an editor restart, and new questions stay shown`, async () => {
    // Arrange: the first answer read a file of its own.
    const storage = createWorkspaceStorage()
    const answerFrom = (path: string): WikiTurnResult => ({
      ...answered('x'.repeat(length)),
      citations: {},
      readSources: [{ path, sha256: 'a'.repeat(64), shown: 3, total: 3 }],
    })
    const before = createWikiConversations(() => storage)('/repo', '/repo/wiki')
    for (let index = 1; index <= questions; index++)
      await askHeld(before, `Question ${index}`).answer(
        answerFrom(index === 1 ? 'src/former.ts' : 'src/a.ts'),
      )
    const restored = createWikiConversations(() => storage)(
      '/repo',
      '/repo/wiki',
    )
    /** The turns that are shown while the Wiki holds these files. */
    const shownWith = (...paths: string[]): number[] => {
      const turns = turnsOf(restored)
      const hidden = hiddenWikiTurns(turns, new Set(paths))
      return turns.map(({ id }) => id).filter((id) => !hidden.has(id))
    }

    // Act: the file is left out, and as many questions follow as push out every turn before them.
    const shownWithIt = shownWith('src/a.ts', 'src/former.ts')
    const shownWithoutIt = shownWith('src/a.ts')
    const keptFiles = new Set(turnsOf(restored).flatMap(pathsOfWikiTurn))
    for (let index = 1; index <= questions; index++) {
      const hidden = hiddenWikiTurns(turnsOf(restored), new Set(['src/a.ts']))
      restored.ask(
        'Next?',
        async () => answerFrom('src/a.ts'),
        Math.max(0, ...hidden),
      )
      await new Promise((resolve) => setImmediate(resolve))
    }

    // Assert
    assert.equal(shownWithIt.length, kept)
    assert.deepEqual(shownWithoutIt, [])
    assert.deepEqual([...keptFiles].toSorted(), ['src/a.ts', 'src/former.ts'])
    assert.equal(shownWith('src/a.ts').length, kept)
  })

// Bug: a question whose page was closed while the editor listed its models opened a chat nobody waited for.
test('a question tells whether a page still shows it: at once while one waits, and not a second after it was closed', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const conversation = createWikiConversation()
  const { run } = askHeld(conversation, 'Where is it?')
  const page = new AbortController()
  const { revision } = conversation.read()

  // Act
  void conversation.waitForChange(revision, page.signal)
  const whileItWaits = await run.isWatched()
  page.abort()
  const afterItClosed = run.isWatched()
  await new Promise((resolve) => setImmediate(resolve))
  context.mock.timers.tick(1_000)

  // Assert
  assert.equal(whileItWaits, true)
  assert.equal(await afterItClosed, false)
})

// Bug: Stop that only hid the question left the model answering, and its late answer came back into the page.
test('Stop ends the request to the model, keeps the text so far, and nothing the model still says changes it', async () => {
  // Arrange
  const conversation = createWikiConversation()
  const { id, run, answer } = askHeld(conversation, 'Where is it saved?')
  run.onReading({
    readSources: [
      { path: 'src/a.ts', sha256: 'a'.repeat(64), shown: 1, total: 9 },
    ],
    notSeen: {
      names: [],
      withheldNames: [],
      changedPaths: [],
      droppedMarks: 0,
    },
  })
  run.onText('It is saved in', {})

  // Act
  conversation.stop(id! + 1)
  const isRunningAfterAnotherStop = conversation.isRunning()
  conversation.stop(id)
  run.onText('It is saved in src/a.ts.', {})
  await answer(answered('It is saved in src/a.ts.'))

  // Assert
  assert.equal(isRunningAfterAnotherStop, true)
  assert.equal(run.signal.aborted, true)
  const [turn] = turnsOf(conversation)
  assert.equal(turn!.state, 'stopped')
  assert.equal(turn!.text, 'It is saved in')
  assert.equal(turn!.readSources[0]?.path, 'src/a.ts')
})

// Bug: two questions at once would answer over each other.
test('a question asked while another one runs is not started, and one asked after its end is', async () => {
  // Arrange
  const conversation = createWikiConversation()
  const first = askHeld(conversation, 'First?')

  // Act
  const meanwhile = conversation.ask('Second?', async () => answered('No.'))
  await first.fail(new Error('The model is gone.'))
  const afterwards = conversation.ask('Third?', async () => answered('Yes.'))

  // Assert
  assert.equal(meanwhile, undefined)
  assert.equal(afterwards, 2)
  assert.deepEqual(
    turnsOf(conversation).map(({ question, note }) => [question, note]),
    [
      ['First?', 'The model is gone.'],
      ['Third?', undefined],
    ],
  )
  assert.deepEqual(first.run.earlierTurns, [])
})

// Bug: opening another chapter stopped the answer; and a question of a closed tab must still not run on for nobody.
test('a running question goes on while a page waits for it and over a change of chapter, and ends fifteen seconds after the last page went', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const conversation = createWikiConversation()
  const { run } = askHeld(conversation, 'Where is it saved?')
  const { revision } = conversation.read()
  const firstChapter = new AbortController()
  const secondChapter = new AbortController()

  // Act: a page waits for eighteen seconds and goes; the next chapter loads ten seconds later, waits and goes too.
  const waitOfFirst = conversation.waitForChange(revision, firstChapter.signal)
  context.mock.timers.tick(18_000)
  firstChapter.abort()
  await waitOfFirst
  context.mock.timers.tick(10_000)
  const waitOfSecond = conversation.waitForChange(
    revision,
    secondChapter.signal,
  )
  const isRunningInSecondChapter = conversation.isRunning()
  secondChapter.abort()
  await waitOfSecond
  context.mock.timers.tick(14_999)
  const isRunningBeforeTheLimit = conversation.isRunning()
  context.mock.timers.tick(1)

  // Assert
  assert.equal(isRunningInSecondChapter, true)
  assert.equal(isRunningBeforeTheLimit, true)
  assert.equal(conversation.isRunning(), false)
  assert.equal(run.signal.aborted, true)
  assert.equal(
    turnsOf(conversation)[0]!.note,
    'Stopped, because no page waited for the answer.',
  )
})

// Bug: a model that never answers kept the question, and with it the form, busy for ever.
test('a question ends as not answered after ten minutes, although a page still waits', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const conversation = createWikiConversation()
  const { run } = askHeld(conversation, 'Where is it saved?')
  const page = new AbortController()

  // Act
  for (let waited = 0; waited < 600_000; waited += 20_000) {
    const wait = conversation.waitForChange(
      conversation.read().revision,
      page.signal,
    )
    context.mock.timers.tick(20_000)
    await wait
  }

  // Assert
  assert.equal(run.signal.aborted, true)
  assert.equal(turnsOf(conversation)[0]!.state, 'failed')
  assert.match(turnsOf(conversation)[0]!.note!, /longer than 10 minutes/)
})

// Bug: a page told of every chunk of a stream did nothing but read the conversation.
test('a waiting page is told once for the text of 150 milliseconds, and at once when the answer is complete', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const conversation = createWikiConversation()
  const { run, answer } = askHeld(conversation, 'Where is it saved?')
  const page = new AbortController().signal
  const { revision } = conversation.read()
  let isTold = false
  const wait = conversation.waitForChange(revision, page).then(() => {
    isTold = true
  })

  // Act
  run.onText('It', {})
  run.onText('It is', {})
  context.mock.timers.tick(149)
  await Promise.resolve()
  const wasToldEarly = isTold
  context.mock.timers.tick(1)
  await wait
  const revisionAfterText = conversation.read().revision
  const nextWait = conversation.waitForChange(revisionAfterText, page)
  context.mock.timers.reset()
  await answer(answered('It is saved in src/a.ts.'))
  await nextWait

  // Assert
  assert.equal(wasToldEarly, false)
  assert.equal(revisionAfterText, revision + 1)
  assert.equal(turnsOf(conversation)[0]!.state, 'done')
})
