import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { createBashScriptRunAsker } from '../utils/createBashScriptRunAsker'
import { describeBashScriptEndRegion } from '../utils/describeBashScriptEnd'
import { describeBashScriptReplayRow } from '../utils/describeBashScriptReplay'
import { projectBashScriptState } from '../utils/projectBashScriptState'
import { readBashScriptHistoryResource } from '../utils/readBashScriptHistoryResource'

import { recordCountRun } from './utils/bashScriptHarness'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'

before(async () => {
  await realProcessStart(process.pid)
})

// Protects: a replay opens from the library after the project is gone, names the Bash that ran, and never its folder.
test('a recorded Bash script run is a complete replay that names its Bash and its exit code, never the project folder', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context)
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'codebook-project-')))

  // Act
  const studyId = await recordCountRun(repository, project)
  // not cleanup: the replay has to stand without the project it was recorded in.
  await rm(project, { recursive: true })
  const [summary] = await repository.bashScriptHistories.list()
  const { entries } = await repository.bashScriptHistories.read(studyId)
  const target = entries.find((entry) => entry.type === 'target')
  const output = entries.find((entry) => entry.type === 'output')

  // Assert
  assert.equal(repository.resolve(studyId)?.profile, 'bash-script')
  assert.equal(summary?.status, 'complete')
  assert.deepEqual(summary?.captureMissing, [])
  assert.ok(target?.type === 'target')
  assert.match(target.bashVersion ?? '', /^\d+\.\d+\.\d+/)
  assert.equal(target.firstLine, '#!/bin/bash')
  assert.equal(
    output?.type === 'output' && output.text,
    '2 files: a.txt b.txt\n',
  )
  assert.equal(JSON.stringify(entries).includes(project), false)
  assert.equal(
    describeBashScriptReplayRow(summary),
    "How does the script count the files? · Bash script replay · scripts/count → exit code 0 · 2 of 2 stops · Saved; the chat's explanation is not saved yet",
  )
})

/** Makes an empty project folder that goes with the test. */
function projectFolder(context: TestContext): string {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'codebook-project-')))
  context.after(() => removeTestFolder(project))
  return project
}

// Protects: a password that is also a part of a file's name could be read by comparing the masked header with the stops beside it, and the replay named a script that does not exist.
test('a saved Bash script run names its script as its stops do, also when a secret argument is a part of the name', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context)

  // Act
  const studyId = await recordCountRun(repository, projectFolder(context), {
    args: ['data', '0', '--password', 'count'],
  })
  const { header, entries } = await repository.bashScriptHistories.read(studyId)

  // Assert
  assert.equal(header.script, 'scripts/count')
  assert.deepEqual(
    [...header.declaredStops, ...header.sourceHashes].map(({ path }) => path),
    ['scripts/count', 'scripts/count', 'scripts/count'],
  )
  assert.deepEqual(
    entries.flatMap((entry) =>
      entry.type === 'stop' ? [entry.source.path] : [],
    ),
    ['scripts/count', 'scripts/count'],
  )
  // The question is the learner's text, where the argument stays hidden.
  assert.equal(header.question, 'How does the script [masked] the files?')
})

// Protects: a learner who asked for an argument that was not given read that the debugger had failed, beside a stop that said "was not set".
test('a saved Bash script run tells a value that was not set from one that could not be read', async (context) => {
  // Arrange
  const { repository } = await openServerRepository(context)

  // Act
  const studyId = await recordCountRun(repository, projectFolder(context), {
    inspections: [
      { path: '$2', mode: 'value', required: true },
      { path: 'RANDOM', mode: 'value', required: true },
    ],
  })
  const { entries } = await repository.bashScriptHistories.read(studyId)
  const stop = entries.find((entry) => entry.type === 'stop')
  const summary = await repository.bashScriptHistories.summarize(studyId)

  // Assert
  assert.deepEqual(stop?.type === 'stop' && stop.unavailable, [
    { path: 'value:$2', reason: 'It was not set at this stop.' },
    {
      path: 'value:RANDOM',
      reason: 'The debugger could not read this required value at the stop.',
    },
  ])
  assert.deepEqual(
    summary?.captureMissing.map(({ text }) => text),
    [
      'value:$2 was not set at stop 1.',
      'value:RANDOM at stop 1 could not be read.',
    ],
  )
})

// Protects: a learner with an older Codebook in a second editor gets a page of schema issues instead of what to do.
test('a Bash script replay of a newer Codebook is refused with one sentence, and its files stay as they are', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  const studyId = await recordCountRun(repository, projectFolder(context))
  const headerFile = join(
    learningDirectory,
    'bash-scripts.v1',
    studyId,
    'header.json',
  )
  const newer = JSON.stringify({
    ...JSON.parse(await readFile(headerFile, 'utf8')),
    formatVersion: 2,
  })
  await writeFile(headerFile, newer)

  // Act
  const read = readBashScriptHistoryResource(
    repository.bashScriptHistories,
    studyId,
    undefined,
  )

  // Assert
  await assert.rejects(read, {
    message: 'Recorded by a newer Codebook; update Codebook to open it.',
  })
  assert.equal(await readFile(headerFile, 'utf8'), newer)
})

// Protects: a learner who sees a stop unreached learns why that happens, and is not told so about a run that was stopped first.
test('the end of a Bash script replay gives the exit code beside the expected one, and why a stop can stay unreached', () => {
  // Act
  const exited = describeBashScriptEndRegion({
    kind: 'exited',
    result: { exitCode: 2, expectedExitCode: 0 },
    stopsNotReached: [1],
  })
  const [stopped, stoppedByLearner] = (['codebook', 'learner'] as const).map(
    (stoppedBy) =>
      describeBashScriptEndRegion({
        kind: 'stopped',
        stoppedBy,
        stopsNotReached: [1],
      }),
  )

  // Assert
  assert.deepEqual(exited, {
    state: 'Script ended with exit code 2 (0 expected)',
    note: 'Stops not reached: 2. The line did not run, or it ran in another Bash process or as the text of an eval: Codebook pauses the script it starts and the files that script sources, not a script that one starts by its path or with bash. Or the line stands in a background job that still ran when the script ended: Codebook ends such jobs with the script.',
  })
  assert.deepEqual(stopped, {
    state: 'Stopped by Codebook before the script ended',
    note: 'Stops not reached: 2.',
  })
  assert.deepEqual(stoppedByLearner, {
    state: 'Stopped in the debugger before the script ended',
    note: 'Stops not reached: 2.',
  })
})

// Protects: a learner is told neither that a line ran nor that it did not, when only its certainty is missing.
test('the end of a Bash script replay says of a stop that was not certain why it was not shown', () => {
  // Act
  const { note } = describeBashScriptEndRegion({
    kind: 'exited',
    result: { exitCode: 0, expectedExitCode: 0 },
    stopsNotReached: [0, 2],
    stopsDeclined: [{ stopIndex: 0, doubt: 'text-changed' }],
  })
  const allDeclined = describeBashScriptEndRegion({
    kind: 'exited',
    result: { exitCode: 0, expectedExitCode: 0 },
    stopsNotReached: [0],
    stopsDeclined: [{ stopIndex: 0, doubt: 'two-files' }],
  })

  // Assert
  assert.equal(
    note,
    'Stop 1 could not be shown for certain: the file changed after Codebook read it for this run, so the text in it may differ from what Bash ran. Stops not reached: 3. The line did not run, or it ran in another Bash process or as the text of an eval: Codebook pauses the script it starts and the files that script sources, not a script that one starts by its path or with bash. Or the line stands in a background job that still ran when the script ended: Codebook ends such jobs with the script.',
  )
  assert.equal(
    allDeclined.note,
    'Stop 1 could not be shown for certain: the script read two files, or two versions of one, under the same name, and Bash does not say which of them ran.',
  )
})

// Protects: what a killed script left behind is told, and a script that ended politely is not suspected.
test('the run resource says when nobody knows how far the EXIT trap of a stopped script came', () => {
  // Arrange
  const noteOf = (exitTrap: 'ran' | 'unconfirmed'): string | undefined =>
    projectBashScriptState({
      controllable: false,
      stopped: true,
      ending: false,
      instanceId: 'instance',
      runId: 'run',
      itemId: undefined,
      hasError: false,
      sanitize: (text) => text,
      view: {
        state: 'stopped',
        script: 'scripts/count',
        cwd: '.',
        argCount: 0,
        stops: [],
        stopsReached: [],
        pauseGeneration: 0,
        captures: [],
        outputTail: [],
        outputTruncated: false,
        exitTrap,
        stopsDeclined: [],
      },
    }).bashScript?.exitTrapNote

  // Act
  const notes = [noteOf('ran'), noteOf('unconfirmed')]

  // Assert
  assert.deepEqual(notes, [
    undefined,
    'The script did not end when it was asked to, so Codebook killed it. Whether its EXIT trap ran to the end is not known: what the trap cleans up may still be there.',
  ])
})

// Protects: the chat gives the learner the true reason of a missing stop, never a guess whether its line ran.
test('the run resource gives the reason of a stop that was not certain, and the general note only for a stop that did not run', () => {
  // Arrange
  const stops = [
    { index: 0, path: 'scripts/lib.sh', line: 2 },
    { index: 1, path: 'scripts/run', line: 6 },
  ]
  const missedStops = (
    declared: typeof stops,
    state: 'ended' | 'running' = 'ended',
  ) => {
    const { bashScript } = projectBashScriptState({
      controllable: false,
      stopped: false,
      ending: false,
      instanceId: 'instance',
      runId: 'run',
      itemId: undefined,
      hasError: false,
      sanitize: (text) => text,
      view: {
        state,
        script: 'scripts/run',
        cwd: '.',
        argCount: 0,
        stops: declared,
        stopsReached: [],
        pauseGeneration: 0,
        captures: [],
        ...(state === 'ended'
          ? { result: { exitCode: 0, expectedExitCode: 0 } }
          : {}),
        outputTail: [],
        outputTruncated: false,
        stopsDeclined: [{ stopIndex: 0, doubt: 'read-unseen' }],
      },
    })
    return {
      declined: bashScript?.stopsDeclined,
      hasGeneralNote: bashScript?.stopsNotReachedNote !== undefined,
    }
  }

  // Act
  const onlyDeclined = missedStops(stops.slice(0, 1))
  const oneNeverRan = missedStops(stops)
  const whileRunning = missedStops(stops, 'running')

  // Assert
  assert.deepEqual(onlyDeclined, {
    declined: [
      {
        stopIndex: 0,
        note: 'Stop 1 could not be shown for certain: Codebook has no file that is proven to be the one Bash read under this name (it may have been gone right after the read), so it cannot say which text ran.',
      },
    ],
    hasGeneralNote: false,
  })
  assert.equal(oneNeverRan.hasGeneralNote, true)
  // A loop can still reach the line with certainty.
  assert.deepEqual(whileRunning, {
    declined: undefined,
    hasGeneralNote: false,
  })
})

// Protects: the learner decides on the script, folder and arguments that will really run, and only Run once starts them.
test('the confirmation names the script, its folder and its arguments, and only Run once confirms', async () => {
  // Arrange
  const shown: { title: string; detail: string; label: string }[] = []
  let answer: string | undefined = 'Run once'
  const ask = createBashScriptRunAsker(
    async (title, detail, label) => {
      shown.push({ title, detail, label })
      return answer
    },
    () => undefined,
  )
  const question = {
    runId: 'abcdef0123456789',
    script: 'scripts/check',
    cwd: '.',
    argsPreview: ', 1 argument ["--fast"]',
  }

  // Act
  const confirmed = await ask(question, new AbortController().signal)
  answer = undefined
  const dismissed = await ask(question, new AbortController().signal)

  // Assert
  assert.equal(confirmed, true)
  assert.equal(dismissed, false)
  assert.equal(shown[0]?.title, 'Run scripts/check once?')
  assert.match(
    shown[0]?.detail ?? '',
    /script scripts\/check once, in the root of the repository, 1 argument \["--fast"\], under/,
  )
  assert.match(
    shown[0]?.detail ?? '',
    /may change files, databases or remote services/,
  )
  assert.equal(shown[0]?.label, 'Run once')
})
