import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { pausedAt } from './utils/laravelRunHarness'
import { laravelRunInService } from './utils/laravelRunInService'
import { commitLiveCheckpoint } from './utils/pausedEntryRun'
import { debuggerStateOf } from './utils/recordedStopEntry'

/** What the page's script holds before its request, put together here so no line of this file looks like a secret. */
const TOKEN = ['mark', 'of', 'the', 'form', 'behind', 'it'].join('.')

/** Lists the files below a folder that hold a text. @example await filesWith(folder, TOKEN) // => ['7f0c…/snapshot.json'] */
async function filesWith(folder: string, text: string): Promise<string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
  const held = await Promise.all(
    files.map(async (file) => (await readFile(file, 'utf8')).includes(text)),
  )
  return files.filter((_file, index) => held[index])
}

/** Starts a run whose page stands before its request and holds the token as `nextTheme`. */
async function pageHoldsTheToken(context: TestContext) {
  const run = await laravelRunInService(context, {
    extra: { capturedValue: TOKEN },
  })
  run.harness.run.action('op-1', 'repository-operation')
  const snapshot = await pausedAt(run.harness, 'browser')
  const uri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(snapshot.id)}`,
  )
  const { directory } = run.library
  return {
    ...run,
    snapshot,
    uri,
    readSnapshot: () => readResource(run.service, uri),
    checkpoint: () =>
      commitLiveCheckpoint(
        run.service,
        run.record,
        run.library,
        run.service.recordings!,
      ),
    /** Lets the page send its request, which PHP serves up to its stop, the run come to its result and its application end: until then the state still moves, and a study is not saved from a state that moves while it is read. */
    finish: async (): Promise<void> => {
      await run.harness.run.continue('browser', snapshot.pause)
      const request = run.harness.php.hit(
        1,
        await run.harness.sent('9', 'POST', '/orders'),
      )
      const { pause } = await pausedAt(run.harness, 'server')
      await run.harness.run.continue('server', pause)
      await request
      await run.completed()
      await waitUntil(() => {
        const { resourcesReleased, state } = run.service.state(run.record)
        return resourcesReleased && state !== 'stopping'
      }, 'the end of the application')
    },
    /** Opens the study and its recording as a new window does. */
    reopened: async (studyId: string) => {
      const library = new LearningLibrary(directory, run.library.workspaceKey)
      const recordings = new RecordingStore(directory, library.workspaceKey)
      return {
        study: await library.readStudy(studyId),
        recording: await recordings.readContext(studyId),
      }
    },
  }
}

// Value: protects=the token of the learner's session: the page holds it in a variable that says nothing and pauses before `fetch`, the chat explains that pause and the study is saved; only the request behind it says that the text is a secret, and from then on it stands neither in the chat's answers nor in the replay nor in a file of the run; fails_when=the mask reaches only what is recorded after it was told, the save keeps an earlier pause or explanation as it was, or refuses the hidden one; no_claim=what the chat read before the request, and a page that Laravel itself drew
test('a token that the page held before its request is hidden in the pause, the explanation and the saved study', async (context) => {
  // Arrange
  const run = await pageHoldsTheToken(context)
  const { service, receipt, snapshot, uri } = run
  await service.explain({
    ...receipt,
    key: 'before',
    snapshotUri: uri,
    sourceHash: snapshot.source.hash,
    valuePaths: ['value:nextTheme'],
    interpretation: `The page holds ${TOKEN} and has not sent it yet.`,
    learningSummary: {
      question: 'What does the form send?',
      title: 'The token of the form',
      summary: `The page sends ${TOKEN} with the entry.`,
      participants: [{ id: 'page', label: 'Page' }],
      steps: [
        {
          id: 'hold',
          from: 'page',
          to: 'page',
          label: 'Hold the token',
          explanation: 'The page stands before its request.',
          evidence: 'observed',
          reference: { snapshotUri: uri, sourceHash: snapshot.source.hash },
        },
      ],
    },
  })
  const early = await run.checkpoint()
  assert.match(JSON.stringify(early.archive), /mark\.of\.the\.form/)
  // Act
  run.harness.php.tellSecrets([TOKEN])
  const asRead = await waitUntil(async () => {
    const answer = await run.readSnapshot()
    assert.ok('text' in answer)
    return answer.text.includes('[masked]') ? answer.text : undefined
  }, 'the hidden pause')
  await run.finish()
  await service.stop(receipt)
  const { archive } = await run.checkpoint()
  // Assert
  assert.doesNotMatch(asRead, /mark\.of\.the\.form/)
  const { study, recording } = await run.reopened(archive.id)
  assert.ok(study.profile === 'repository-browser')
  assert.deepEqual(study.observations[0]!.values, {
    'value:nextTheme': '[masked]',
  })
  assert.deepEqual(
    study.observations[0]!.interpretations.map(({ text, facts }) => [
      text,
      facts,
    ]),
    [
      [
        'The page holds [masked] and has not sent it yet.',
        [{ inspectionIndex: 0, redacted: true }],
      ],
    ],
  )
  assert.equal(
    study.learningSummary?.content.summary,
    'The page sends [masked] with the entry.',
  )
  assert.equal(study.observations.length, 2)
  assert.equal(
    recording.context.study.observations[0]!.values['value:nextTheme'],
    '[masked]',
  )
  assert.deepEqual(await filesWith(run.harness.directory, TOKEN), [])
})

// Value: protects=a page that polls while it stands at a stop: its request can tell the token after the values of the pause were read and before the pause is recorded; fails_when=only what was recorded before the request is looked through; no_claim=none
test('a token that a request told while the pause was being read is hidden in that pause too', async (context) => {
  // Arrange
  let whenPictured = (): void => undefined
  const run = await laravelRunInService(context, {
    extra: { capturedValue: TOKEN, onScreenshot: () => whenPictured() },
  })
  // The picture is taken between the reading of the values and the record of the pause.
  whenPictured = (): void => run.harness.php.tellSecrets([TOKEN])
  // Act
  run.harness.run.action('op-1', 'repository-operation')
  await pausedAt(run.harness, 'browser')
  // Assert
  await waitUntil(
    () => run.record.runtime!.learnerSecrets!.has(TOKEN),
    'the hidden token',
  )
})

// Value: protects=the token inside an object, whose one line in Variables shows the beginning of a long text alone; fails_when=the member is hidden and the half of it stays in the line above, live, in a file or in the saved study; no_claim=how an editor cuts a long text
test('the beginning of a late token does not stay in the line of the object that holds it', async (context) => {
  // Arrange
  const run = await pageHoldsTheToken(context)
  const { frames, ...state } = debuggerStateOf('save', [
    [
      'Local',
      {
        form: {
          value: "{csrf: 'mark.of.the…', title: 'Tea', …}",
          type: 'Object',
          members: { csrf: `'${TOKEN}'`, title: "'Tea'", pages: '12' },
        },
      },
    ],
  ])
  const [frame] = run.snapshot.debugger!.frames
  run.snapshot.debugger = {
    ...state,
    frames: [{ ...frame!, name: 'save', scopes: frames[0]!.scopes }],
  }
  await run.checkpoint()
  // Act
  run.harness.php.tellSecrets([TOKEN])
  await run.finish()
  await run.service.stop(run.receipt)
  const { archive } = await run.checkpoint()
  // Assert
  const { study } = await run.reopened(archive.id)
  assert.ok(study.profile === 'repository-browser')
  assert.deepEqual(
    study.observations[0]!.debugger!.variables.map(({ name, value }) => [
      name,
      value,
    ]),
    [
      ['form', "{csrf: '[masked]', title: 'Tea', pages: 12}"],
      ['csrf', "'[masked]'"],
      ['title', "'Tea'"],
      ['pages', '12'],
    ],
  )
  assert.deepEqual(await filesWith(run.harness.directory, 'mark.of.the'), [])
})

// Value: protects=the token of the learner's session in a run with stops in the page alone, where only the browser tells that a header brings one; fails_when=what the browser sends is hidden in later texts and not in the pause before; no_claim=a token that the page sends in the body of a request, which the browser does not tell
test('a token that the browser sends in a header is hidden in the pause before it, without PHP telling it', async (context) => {
  // Arrange
  const run = await pageHoldsTheToken(context)
  // Act
  run.harness.emitPageEvent('Network.requestWillBeSentExtraInfo', {
    requestId: '9',
    associatedCookies: [],
    headers: { 'X-CSRF-TOKEN': TOKEN },
  })
  // Assert
  await waitUntil(async () => {
    const answer = await run.readSnapshot()
    return 'text' in answer && !answer.text.includes(TOKEN)
  }, 'the hidden pause')
})

// Value: protects=the editor while a page polls: every answer of Laravel brings new cookies, and only what the learner could read of them is kept for the masks of the whole window; fails_when=each poll adds its cookies there, so every save starts again and every text is compared with hundreds; no_claim=how many a page brings
test('a secret that no pause shows is not kept for the whole window', async (context) => {
  // Arrange
  const run = await pageHoldsTheToken(context)
  // Act
  run.harness.php.tellSecrets(['a-cookie-of-the-first-poll'])
  run.harness.php.tellSecrets(['a-cookie-of-the-next-poll', TOKEN])
  await waitUntil(
    () => run.record.runtime!.learnerSecrets!.has(TOKEN),
    'the hidden token',
  )
  // Assert
  assert.deepEqual([...run.record.runtime!.learnerSecrets!], [TOKEN])
})

// Value: protects=the rest of the learner's run: a text they typed in secret can be the name of a variable that a saved pause was asked for, and the study goes on being saved; fails_when=the save hides the name in the earlier pause, which is refused as another pause, so nothing after it is kept, or a token beside the name stays for its sake; no_claim=that name, which stands in the article's source too
test('a secret that is the name of a read variable does not end the saving of the run', async (context) => {
  // Arrange
  const run = await pageHoldsTheToken(context)
  await run.checkpoint()
  // Act
  await run.service.registerLearnerSecrets(['nextTheme'])
  run.harness.php.tellSecrets([TOKEN])
  await run.finish()
  const { archive } = await run.checkpoint()
  // Assert
  const { study } = await run.reopened(archive.id)
  assert.ok(study.profile === 'repository-browser')
  assert.deepEqual(
    study.observations.map(({ values }) => values),
    [
      { 'value:nextTheme': '[masked]' },
      { "value:$data['title']": "'お茶の時間'" },
    ],
  )
})
