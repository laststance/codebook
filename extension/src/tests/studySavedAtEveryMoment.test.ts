import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { assertStudyCheckpoint } from '../utils/assertStudyCheckpoint'
import {
  captureStudy,
  captureStudyRaw,
  projectCapturedStudy,
} from '../utils/captureStudy'
import { commitStudyCheckpoint } from '../utils/commitStudyCheckpoint'
import { typedSoFarOf } from '../utils/typedTextWords'
import { unmetNoteOf } from '../utils/unmetNoteOf'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'
import { recordedRunInService } from './utils/recordedRunInService'

const OPERATION_ACTION = 'repository-operation'
const typeTodo: RepositoryOperation = {
  kind: 'text',
  title: 'Type the todo',
  selector: '#new',
  text: 'Buy milk',
}
const typeAmount: RepositoryOperation = {
  kind: 'text',
  title: 'Amount',
  selector: '#amount',
  text: '120',
}
const create: RepositoryOperation = {
  kind: 'click',
  title: 'Create',
  selector: 'button[type=submit]',
}
/** An own `after` of the last operation, which the page never shows. */
const TYPED_IS_SHOWN = [{ kind: 'visible', selector: '#typed' }] as const

/** Hosts a run and saves its study as the Study pane does: each checkpoint is committed beside the one saved before it, together with what the recording keeps of it, and a refused save throws. */
async function savedRun(
  context: TestContext,
  open: () => Promise<ConfiguredRuntimeHarness>,
) {
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, open)
  // Every accepted checkpoint, the latest last.
  const saved: ConfiguredStudy[] = []
  return {
    harness,
    act: (key: string, correctedSelector?: string) =>
      service.performAction({
        ...receipt,
        action: OPERATION_ACTION,
        key,
        ...(correctedSelector ? { correctedSelector } : {}),
      }),
    continueStop: () =>
      service.continue(
        service.state(record).participants.browser.continueArguments!,
      ),
    stop: () => service.stop(receipt),
    until: (status: string) =>
      waitUntil(() => harness.run.view().status === status, `status ${status}`),
    /** Saves the study at this moment and says what it keeps of one operation. */
    async save(operation: number): Promise<string> {
      const raw = await captureStudyRaw(service, record, library.workspaceKey, [
        ...(record.runtime?.structuralEvents?.() ?? []),
      ])
      assert.ok(raw)
      const { archive, contextFailure } = await commitStudyCheckpoint({
        library,
        recordings: service.recordings,
        service,
        record,
        previewArchive: projectCapturedStudy(raw, library.workspaceKey, {
          priorArchive: saved.at(-1),
          secrets: new Set<string>(),
        }),
        raw,
        checkpointRevision: service.beginHistory(
          record,
          raw.materialSignature,
        )!,
        isTakenAfterSealedStop: false,
      })
      // The replay needs the recording's part too.
      if (contextFailure) throw contextFailure
      assert.ok(archive.profile === 'repository-browser')
      saved.push(archive)
      const kept = archive.operations![operation - 1]!
      return [
        `format ${archive.version}`,
        kept.state,
        ...(kept.afterNotMet ? ['after not met'] : []),
        ...(kept.correctedSelector ? [kept.correctedSelector] : []),
        ...(archive.stopsNotReached ?? []).map(
          ({ declaredIndex }) => `without stop ${declaredIndex + 1}`,
        ),
      ].join(', ')
    },
    lastSentence: () =>
      unmetNoteOf(saved.at(-1)!.observations.at(-1)!, saved.at(-1)!)
        .unmetSentence,
    /** Reads the saved study again from its files, as a library opened after a restart does. */
    async reopen(): Promise<ConfiguredStudy> {
      const study = await new LearningLibrary(
        directory,
        library.workspaceKey,
      ).readStudy(saved.at(-1)!.id)
      assert.ok(study.profile === 'repository-browser')
      return study
    },
    /** Checks the study on every turn of the event loop until the returned function is called, which gives each refusal with the moment it came at, and how many checkpoints were accepted. */
    checkEveryTurn(): () => Promise<{ refusals: string[]; accepted: number }> {
      const refusals = new Set<string>()
      let isChecking = true
      const checkOnce = async (): Promise<void> => {
        const moment = JSON.stringify(
          harness.run.view().operations?.map(({ state, ack }) => [state, ack]),
        )
        try {
          const archive = await captureStudy(
            service,
            record,
            library.workspaceKey,
            { priorArchive: saved.at(-1) },
          )
          if (archive?.profile !== 'repository-browser') return
          const [prior] = saved.slice(-1)
          if (prior) assertStudyCheckpoint(prior, archive)
          saved.push(archive)
        } catch (error) {
          refusals.add(`${moment}: ${String(error)}`)
        }
      }
      const checking = (async (): Promise<void> => {
        while (isChecking) {
          await checkOnce()
          await setImmediate()
        }
      })()
      return async () => {
        isChecking = false
        await checking
        await checkOnce()
        return { refusals: [...refusals], accepted: saved.length }
      }
    },
  }
}

// Protects from: a learner's replay that keeps no state after its first stop, because the run gave up a stop, had its next operation refused twice, and the study refused to hold what the run said at one of these moments.
test('a run saves its study at every moment of an operation that lost its stop, was refused twice, and was then sent corrected', async (context) => {
  // Arrange: operation 2 names a field the page lacks, and the debugger cannot place its stop.
  const run = await savedRun(context, () =>
    configuredRuntimeHarness(
      context,
      undefined,
      [
        {
          line: 1,
          column: 7,
          inspections: [{ path: 'enabled', mode: 'value', required: true }],
        },
      ],
      {
        operations: {
          operations: [create, typeAmount, { ...create, title: 'Again' }],
          stopOperations: [1, 2],
          missingControls: ['#amount', '#wrong'],
          controls: { '#amount-field': { tagName: 'input', type: 'text' } },
        },
      },
    ),
  )
  const { harness } = run
  const untilRefused = () =>
    waitUntil(() => harness.run.view().operationRefused, 'the refusal')
  await run.act('create')
  await run.until('paused-browser')
  await run.continueStop()
  await run.until('ready')
  harness.rejectBreakpointBinding()
  harness.suppressInputPause()

  // Act: save at each moment.
  const moments: string[] = []
  await run.act('amount')
  await untilRefused()
  moments.push(await run.save(2))
  await run.act('amount-2', '#wrong')
  moments.push(await run.save(2))
  await untilRefused()
  moments.push(await run.save(2))
  await run.act('amount-3', '#amount-field')
  await run.until('ready')
  moments.push(await run.save(2))
  await run.stop()
  moments.push(await run.save(2))

  // Assert
  assert.deepEqual(moments, [
    'format 31, not-run, without stop 2',
    'format 31, sending, #wrong, without stop 2',
    'format 31, not-run, without stop 2',
    'format 31, done, #amount-field, without stop 2',
    'format 31, done, #amount-field, without stop 2',
  ])
})

// Protects from: a study that cannot be saved any more once the chat's corrected selector was refused too and the run was stopped, or a replay that says the text was sent there.
test('a run stopped after its corrected selector was refused too keeps its study, which claims no corrected operation', async (context) => {
  // Arrange
  const run = await savedRun(context, () =>
    configuredRuntimeHarness(context, undefined, [], {
      operations: {
        operations: [create, typeAmount, { ...create, title: 'Again' }],
        stopOperations: [1],
        missingControls: ['#amount', '#wrong'],
      },
    }),
  )
  const { harness } = run
  await run.act('create')
  await run.until('paused-browser')
  await run.continueStop()
  await run.until('ready')
  await run.act('amount')
  await waitUntil(() => harness.run.view().operationRefused, 'the refusal')

  // Act
  await run.act('amount-2', '#wrong')
  const whilePreparing = await run.save(2)
  const sentenceWhilePreparing = run.lastSentence()
  await waitUntil(() => harness.run.view().operationRefused, 'the refusal')
  await run.stop()
  const afterStop = await run.save(2)

  // Assert
  assert.equal(whilePreparing, 'format 31, sending, #wrong')
  assert.equal(
    sentenceWhilePreparing,
    'Operation 2 (Amount) was to go to #wrong, because Codebook had refused its declared target; nothing of it was sent.',
  )
  assert.equal(afterStop, 'format 31, not-run')
  assert.equal(run.lastSentence(), undefined)
})

// Protects from: the learner who presses Stop, or whose editor fails, while the run takes its last picture: the end of the replay was lost, because the study took what did not hold for a claim of an operation that is not done.
test('a run whose declared result was not seen can be saved while it takes its last picture, after Stop and after a failure', async (context) => {
  for (const { after, ending, moments } of [
    {
      after: TYPED_IS_SHOWN,
      ending: 'stop',
      moments: [
        'format 31, paused, after not met',
        'format 31, paused, after not met',
      ],
    },
    {
      after: undefined,
      ending: 'stop',
      moments: [
        'format 31, paused, after not met',
        'format 31, paused, after not met',
      ],
    },
    {
      after: TYPED_IS_SHOWN,
      ending: 'completed',
      moments: [
        'format 31, paused, after not met',
        'format 31, done, after not met',
      ],
    },
    {
      after: undefined,
      ending: 'failed',
      moments: ['format 31, failed, after not met'],
    },
  ]) {
    // Arrange
    const run = await savedRun(context, () =>
      configuredRuntimeHarness(context, undefined, [], {
        operations: {
          operations: [
            typeTodo,
            { ...create, ...(after ? { after: [...after] } : {}) },
          ],
          stopOperations: [2],
        },
      }),
    )
    const { harness } = run
    await run.act('type')
    await run.until('ready')
    await run.act('create')
    await run.until('paused-browser')
    if (after)
      harness.failOperationAfterWith(2, {
        conditionIndex: 0,
        reason: 'not-visible',
      })
    else harness.failAfterWith({ conditionIndex: 0, reason: 'not-visible' })
    if (ending === 'failed') harness.rejectCapture('after')
    const lastPicture =
      ending === 'failed' ? undefined : harness.holdCapture('after')

    // Act
    const seen: string[] = []
    const continued = run.continueStop()
    if (lastPicture) {
      await lastPicture.started
      seen.push(await run.save(2))
      const stopped = ending === 'stop' ? run.stop() : undefined
      lastPicture.release()
      await stopped
    }
    await run.until(ending === 'stop' ? 'cancelled' : ending)
    await continued
    // The service releases a run that ended by itself, on its next tick: a study read while it does is discarded, and the Study pane reads it again once the release is over. Stop joins that release.
    await run.stop()
    seen.push(await run.save(2))

    // Assert
    assert.deepEqual(seen, moments)
  }
})

// Protects from: a replay that stays at the first stop: once a declared part did not come, every later checkpoint was refused, because the recording took the stop's added number for a changed fact.
test('a run saved at a stop is saved again after its declared result was not seen', async (context) => {
  // Arrange
  const run = await savedRun(context, () =>
    configuredRuntimeHarness(context, undefined, [], {
      operations: { operations: [typeTodo, create], stopOperations: [2] },
    }),
  )
  const { harness } = run
  await run.act('type')
  await run.until('ready')
  await run.act('create')
  await run.until('paused-browser')

  // Act
  const atTheStop = await run.save(2)
  harness.failAfterWith({ conditionIndex: 0, reason: 'not-visible' })
  await run.continueStop()
  await run.until('completed')
  await run.stop()
  const atTheEnd = await run.save(2)

  // Assert
  assert.equal(atTheStop, 'format 26, paused')
  assert.equal(atTheEnd, 'format 31, done, after not met')
  assert.equal((await run.reopen()).observations[0]?.declaredIndex, 0)
})

// Protects from: the replay of a flow whose last operation led to the sign-in page: the run said both that the operation's after did not hold and that the learner has to sign in, and its study was refused.
test('a run whose last operation ended on the sign-in page saves what did not hold', async (context) => {
  // Arrange
  const run = await savedRun(context, () =>
    configuredRuntimeHarness(context, undefined, [], {
      operations: {
        operations: [typeTodo, { ...create, after: [...TYPED_IS_SHOWN] }],
        stopOperations: [2],
        signInPaths: ['/login'],
      },
    }),
  )
  const { harness } = run
  await run.act('type')
  await run.until('ready')
  await run.act('create')
  await run.until('paused-browser')
  harness.failOperationAfterWith(2, {
    conditionIndex: 0,
    reason: 'not-visible',
  })

  // Act
  const continued = run.continueStop()
  harness.landOn('/login', 'document')
  await run.until('failed')
  await continued
  await run.stop()
  const saved = await run.save(2)

  // Assert
  assert.match(harness.run.view().failures[0] ?? '', /^SIGN_IN_REQUIRED/)
  assert.equal(saved, 'format 31, failed, after not met')
})

// Value: protects=the replay of a flow that types a search text in operation 1 and stops only after operation 2: the study is saved while the run stands at that stop and after its end, and it opens again; fails_when=the pause of operation 2 is given the characters of operation 1, or the study (format 32) wants them there and refuses the save; why_new=every other study test stops within the typing; seam=the stand-in page of the runtime harness; no_claim=what Chrome does with the keys (typeKeyByKey tests)
test('a text typed key by key before a later operation is saved with its own operation, not with the stop of the later one, and reopens', async (context) => {
  // Arrange
  const run = await savedRun(context, () =>
    configuredRuntimeHarness(context, undefined, [], {
      operations: {
        operations: [
          { ...typeTodo, text: 'milk', typing: { everyMs: 30 } },
          create,
        ],
        stopOperations: [2],
        // The page takes the keys; no stop pauses it while it does.
        typing: {},
      },
    }),
  )

  // Act
  await run.act('type')
  await run.until('ready')
  await run.act('create')
  await run.until('paused-browser')
  const atTheStop = await run.save(1)
  await run.continueStop()
  await run.until('completed')
  await run.stop()
  const atTheEnd = await run.save(1)
  const reopened = await run.reopen()

  // Assert
  assert.deepEqual(
    [atTheStop, atTheEnd],
    ['format 32, done', 'format 32, done'],
  )
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.deepEqual(
    reopened.operations?.map(({ typedCharacters }) => typedCharacters),
    [4, undefined],
  )
  assert.equal(reopened.observations.length, 1)
  assert.equal(reopened.observations[0]!.typedCharacters, undefined)
  assert.deepEqual(typedSoFarOf(reopened.observations[0]!, reopened), {})
})

// Protects from: a new fact of a run, or a new rule of its study, that disagree at a moment nobody thought of: Stop or a failure there would cost the learner the replay.
test('no moment of a run is refused by its study, whatever the run goes on without', async (context) => {
  const failure = { conditionIndex: 0, reason: 'not-visible' } as const
  const typed: RepositoryOperation = {
    ...typeTodo,
    text: 'milk',
    typing: { everyMs: 30 },
  }
  const runs: [
    string,
    Parameters<typeof configuredRuntimeHarness>[3],
    (run: Awaited<ReturnType<typeof savedRun>>) => Promise<void>,
  ][] = [
    [
      'an after before the last operation, and the result',
      {
        operations: {
          operations: [{ ...typeTodo, after: [...TYPED_IS_SHOWN] }, create],
          stopOperations: [2],
        },
      },
      async (run): Promise<void> => {
        run.harness.failOperationAfterWith(1, failure)
        await run.act('type')
        await run.until('ready')
        await run.act('create')
        await run.until('paused-browser')
        run.harness.failAfterWith(failure)
        await run.continueStop()
        await run.until('completed')
      },
    ],
    [
      'the text the app rewrote while it was typed, and the result',
      {
        operations: {
          operations: [typed],
          stopOperations: [1],
          typing: { pausesAtKey: 2 },
          failValueCheck: ['#new'],
        },
      },
      async (run): Promise<void> => {
        await run.act('type')
        await run.until('paused-browser')
        run.harness.failAfterWith(failure)
        await run.continueStop()
        await run.until('completed')
      },
    ],
    [
      'a corrected target that is a password field',
      {
        operations: {
          operations: [typeAmount, create],
          stopOperations: [2],
          missingControls: ['#amount'],
          controls: { '#pin': { tagName: 'input', type: 'password' } },
        },
      },
      async (run): Promise<void> => {
        await run.act('amount')
        await waitUntil(
          () => run.harness.run.view().operationRefused,
          'the refusal',
        )
        await run.act('amount-2', '#pin')
        await run.until('failed')
      },
    ],
    [
      'all its pictures',
      {
        timedOutScreenshots: [1, 2, 3],
        operations: { operations: [create], stopOperations: [1] },
      },
      async (run): Promise<void> => {
        await run.act('create')
        await run.until('paused-browser')
        await run.continueStop()
        await run.until('completed')
      },
    ],
  ]
  for (const [missing, options, drive] of runs) {
    // Arrange
    const run = await savedRun(context, () =>
      configuredRuntimeHarness(context, undefined, [], options),
    )
    const endChecks = run.checkEveryTurn()

    // Act
    await drive(run)
    await run.stop()
    const { refusals, accepted } = await endChecks()

    // Assert
    assert.deepEqual(refusals, [], `A run without ${missing}`)
    assert.ok(accepted > 10, `Only ${accepted} moments were checked`)
  }
})
