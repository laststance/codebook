import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { createBunTestReadinessCheck } from '../utils/createBunTestReadinessCheck'
import { requireBunTestRuntime } from '../utils/requireBunTestRuntime'
import type { RunBunProgram } from '../utils/resolveBunRuntime'

import { removeTestFolder } from './utils/removeTestFolder'

/** An error as `spawn` raises it when no such program exists. */
function missingProgram(): Error {
  return Object.assign(new Error('spawn bun ENOENT'), { code: 'ENOENT' })
}

/** The identity line a Bun prints for the lookup's script. */
function identity(version: string, executable: string): string {
  return `${JSON.stringify({ version, executable })}\n`
}

/** A program reader that answers per program and records every program it was asked to run. */
function scriptedPrograms(answers: Record<string, () => Promise<string>>) {
  const asked: string[] = []
  const runProgram: RunBunProgram = async (program) => {
    asked.push(program)
    const answer = answers[program]
    if (!answer) throw missingProgram()
    return answer()
  }
  return { asked, runProgram }
}

/** Resolves with what the promise answers, or with 'hung' when it has not answered within the bound; the bound's timer is cleared either way. */
async function withinBound<Value>(
  promise: Promise<Value>,
  boundMs: number,
): Promise<Value | 'hung'> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<'hung'>((resolve) => {
        timer = setTimeout(() => resolve('hung'), boundMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// protects=codebook_status telling the agent that a run with adapter bun-test can find its Bun here, with the release it found; fails_when=a Bun 1.4.5 on the editor's PATH reads not ready, its release is dropped, or a sentence is left in missing; no_claim=a real Bun installation, or that a bun-test run starts (the run path's own tests)
test('a Bun 1.4.5 on the editor PATH makes the bun-test readiness ready with its release', async () => {
  // Arrange
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })

  // Act
  const readiness = await checkBunTest('/opt/homebrew/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, { ready: true, missing: [], version: '1.4.5' })
  assert.deepEqual(programs.asked, ['bun'])
})

// protects=a learner without Bun is named as such before any bun-test start, with where Codebook looked and how to install it; fails_when=no Bun reads ready, or missing names neither Bun nor its minimum release nor the places looked in; no_claim=the installer itself, or a Bun installed outside those two places
test('no Bun on the PATH or in ~/.bun/bin makes the bun-test readiness name Bun, where it looked and how to install it', async () => {
  // Arrange
  const programs = scriptedPrograms({})
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })

  // Act
  const readiness = await checkBunTest('/usr/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor's PATH, then ~/.bun/bin/bun). Ask the learner to install Bun 1.4.4 or later (https://bun.sh) so that \`bun\` is on the editor's PATH or in ~/.bun/bin and to reload the editor window, then call codebook_status again.`,
    ],
  })
  assert.deepEqual(programs.asked, ['bun', '/Users/learner/.bun/bin/bun'])
})

// protects=a learner whose Bun is older than the minimum is told which release was found and how to update it; fails_when=Bun 1.4.3 reads ready, or missing and version leave out the release found or the release to update to; no_claim=how real old Bun releases behave
test('a Bun older than 1.4.4 makes the bun-test readiness not ready, naming the release found', async () => {
  // Arrange
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.3', '/usr/local/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })

  // Act
  const readiness = await checkBunTest('/usr/local/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) is 1.4.3. Ask the learner to update Bun to 1.4.4 or later (\`bun upgrade\`), then call codebook_status again.`,
    ],
    version: '1.4.3',
  })
})

// protects=a learner whose Bun is too old gets one fix from codebook_status and from the bun-test start it then refuses: both name the release found and the release to update to, in the start's own words; fails_when=status words the start's clauses its own way (it asked to "update Bun (`bun upgrade`)" without the release to reach), so the agent relays two different fixes; no_claim=the other findings' sentences (this file and requireBunTestRuntime's tests pin them) or the start's code
test('codebook_status names a too-old Bun with the words of the bun-test start it refuses', async () => {
  // Arrange
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.3', '/usr/local/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })

  // Act
  const readiness = await checkBunTest('/usr/local/bin', '/Users/learner')
  const refusal = await requireBunTestRuntime(
    programs.runProgram,
    '/Users/learner',
  ).then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.deepEqual(readiness.missing, [
    `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) is 1.4.3. Ask the learner to update Bun to 1.4.4 or later (\`bun upgrade\`), then call codebook_status again.`,
  ])
  assert.ok(refusal instanceof StudyError)
  assert.deepEqual(
    { message: refusal.message, recovery: refusal.recoveryOverride },
    {
      message: `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) is 1.4.3, so nothing was launched.`,
      recovery:
        'Update Bun to 1.4.4 or later (`bun upgrade`), then start the test again with a new key.',
    },
  )
})

// protects=a status call while the learner's Bun hangs: it answers within its wait and names Bun as not answering instead of holding the chat; fails_when=the check waits for a Bun that never answers, or the answer reads ready or names no Bun; no_claim=the real probe's own 5 s deadline and process-tree kill (resolveBunRuntime's runBunProgram tests)
test('a Bun that never answers leaves the bun-test readiness bounded by its wait, naming Bun as not answering', async () => {
  // Arrange
  const asked: string[] = []
  const neverAnswers: RunBunProgram = (program) => {
    asked.push(program)
    return new Promise<string>(() => {})
  }
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: neverAnswers,
    waitMs: 100,
  })

  // Act
  const readiness = await withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) did not answer \`bun -e\` within 0.1 seconds. Call codebook_status again; if Bun still does not answer, ask the learner to check that \`bun --version\` works in a terminal.`,
    ],
  })
  assert.deepEqual(asked, ['bun'])
})

// protects=at most one Bun probe at a time: a second status call made while the first probe still runs waits for that probe instead of starting another; fails_when=every status call starts its own probe, so a hung Bun piles up processes while the chat polls status; no_claim=how long the real probe lives (its own deadline)
test('a second bun-test readiness call while the first Bun probe still runs starts no second probe', async () => {
  // Arrange
  const asked: string[] = []
  const neverAnswers: RunBunProgram = (program) => {
    asked.push(program)
    return new Promise<string>(() => {})
  }
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: neverAnswers,
    waitMs: 50,
  })
  await withinBound(checkBunTest('/opt/homebrew/bin', '/Users/learner'), 5_000)

  // Act
  const second = await withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )

  // Assert
  assert.notEqual(second, 'hung')
  assert.deepEqual(asked, ['bun'])
})

// protects=status called often (a chat polling it) does not start Bun at every call: a usable Bun is asked once while its file stays the same; fails_when=each call probes Bun again, or the remembered answer loses its release; no_claim=a Bun replaced without any change to its file's inode, time or size
test('a usable Bun is asked once while its file stays the same', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-bun-readiness-'))
  context.after(() => removeTestFolder(folder))
  const bunFile = join(folder, 'bun')
  await writeFile(bunFile, 'bun 1.4.5')
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', bunFile),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })
  await checkBunTest(folder, '/Users/learner')

  // Act
  const second = await checkBunTest(folder, '/Users/learner')

  // Assert
  assert.deepEqual(second, { ready: true, missing: [], version: '1.4.5' })
  assert.deepEqual(programs.asked, ['bun'])
})

// protects=a learner who updates Bun sees the new release in the next status call; fails_when=the remembered answer is given again after the Bun's file changed, so status keeps naming the old release; no_claim=an update that installs a second Bun earlier on the PATH and leaves the first file unchanged
test('a usable Bun whose file changed is asked again and its new release is named', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-bun-readiness-'))
  context.after(() => removeTestFolder(folder))
  const bunFile = join(folder, 'bun')
  await writeFile(bunFile, 'bun 1.4.5')
  let release = '1.4.5'
  const programs = scriptedPrograms({
    bun: async () => identity(release, bunFile),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })
  await checkBunTest(folder, '/Users/learner')
  await writeFile(bunFile, 'bun 1.4.6, a longer file')
  release = '1.4.6'

  // Act
  const afterUpdate = await checkBunTest(folder, '/Users/learner')

  // Assert
  assert.deepEqual(afterUpdate, { ready: true, missing: [], version: '1.4.6' })
  assert.deepEqual(programs.asked, ['bun', 'bun'])
})

// protects=a remembered Bun belongs to the PATH it was found on: a status call under another PATH looks again; fails_when=a Bun found under one PATH is given for another, where the first bun may be a different program; no_claim=a PATH that changes while a probe runs
test('a usable Bun found under one PATH is asked again when the PATH changes', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-bun-readiness-'))
  context.after(() => removeTestFolder(folder))
  const bunFile = join(folder, 'bun')
  await writeFile(bunFile, 'bun 1.4.5')
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', bunFile),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })
  await checkBunTest(folder, '/Users/learner')

  // Act
  const underOtherPath = await checkBunTest(
    `/opt/other/bin:${folder}`,
    '/Users/learner',
  )

  // Assert
  assert.deepEqual(underOtherPath, {
    ready: true,
    missing: [],
    version: '1.4.5',
  })
  assert.deepEqual(programs.asked, ['bun', 'bun'])
})

// protects=a learner who updates an older Bun sees it ready at the next status call, without a window reload; fails_when=a not-ready answer is remembered, so status keeps naming Bun 1.4.3 after the update; no_claim=the update itself (`bun upgrade`)
test('an older Bun is asked again at the next call, so its update is seen at once', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-bun-readiness-'))
  context.after(() => removeTestFolder(folder))
  const bunFile = join(folder, 'bun')
  await writeFile(bunFile, 'bun 1.4.3')
  let release = '1.4.3'
  const programs = scriptedPrograms({
    bun: async () => identity(release, bunFile),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })
  const beforeUpdate = await checkBunTest(folder, '/Users/learner')
  release = '1.4.5'

  // Act
  const afterUpdate = await checkBunTest(folder, '/Users/learner')

  // Assert
  assert.equal(beforeUpdate.ready, false)
  assert.deepEqual(afterUpdate, { ready: true, missing: [], version: '1.4.5' })
  assert.deepEqual(programs.asked, ['bun', 'bun'])
})

// protects=a status call while the remembered Bun's file sits on a home folder whose file system stopped answering (NFS, SMB): it answers within its wait, naming Bun as not answering, instead of holding codebook_status; fails_when=the remembered Bun's file read is awaited outside the call's wait, so the call never answers; no_claim=a real network file system, or the probe's own deadline
test('a remembered Bun whose file stops answering leaves the bun-test readiness bounded by its wait, naming Bun as not answering', async () => {
  // Arrange
  let fileAnswers = true
  const programs = scriptedPrograms({
    '/Users/learner/.bun/bin/bun': async () =>
      identity('1.4.5', '/Users/learner/.bun/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: () =>
      fileAnswers
        ? Promise.resolve('41203398:1790000000123456789:61734320')
        : new Promise<string | undefined>(() => {}),
    waitMs: 100,
  })
  await checkBunTest('/usr/bin', '/Users/learner')
  fileAnswers = false

  // Act
  const readiness = await withinBound(
    checkBunTest('/usr/bin', '/Users/learner'),
    5_000,
  )

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) did not answer \`bun -e\` within 0.1 seconds. Call codebook_status again; if Bun still does not answer, ask the learner to check that \`bun --version\` works in a terminal.`,
    ],
  })
  assert.deepEqual(programs.asked, ['bun', '/Users/learner/.bun/bin/bun'])
})

// protects=a chat that polls codebook_status while the remembered Bun's file system stopped answering: the polls wait for one read of that file instead of each holding one of libuv's worker threads with its own stat, and start no probe; fails_when=every status call starts its own read of the remembered Bun's file, or a probe; no_claim=how many worker threads libuv has
test('status calls made while the remembered Bun file read still hangs wait for that one read', async () => {
  // Arrange
  let fileAnswers = true
  const reads: string[] = []
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: (path) => {
      reads.push(path)
      return fileAnswers
        ? Promise.resolve('41203398:1790000000123456789:61734320')
        : new Promise<string | undefined>(() => {})
    },
    waitMs: 50,
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  fileAnswers = false

  // Act
  const firstPoll = await withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )
  const secondPoll = await withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )

  // Assert
  assert.deepEqual(
    [firstPoll, secondPoll].map((poll) =>
      poll === 'hung' ? poll : poll.ready,
    ),
    [false, false],
  )
  assert.deepEqual(reads, ['/opt/homebrew/bin/bun', '/opt/homebrew/bin/bun'])
  assert.deepEqual(programs.asked, ['bun'])
})

// protects=a learner who removed or moved the remembered Bun is told at the next status call what the PATH leads to now; fails_when=a missing file reads as an unchanged one, so status keeps naming the removed Bun as ready, or reads as a read that ran out of time; no_claim=a Bun replaced by another file with the same inode, time and size
test('a remembered Bun whose file is gone is asked again at the next call', async () => {
  // Arrange
  let bunInstalled = true
  const answers: Record<string, () => Promise<string>> = {
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  }
  const programs = scriptedPrograms(answers)
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: async () =>
      bunInstalled ? '41203398:1790000000123456789:61734320' : undefined,
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  bunInstalled = false
  delete answers.bun

  // Act
  const readiness = await checkBunTest('/opt/homebrew/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor's PATH, then ~/.bun/bin/bun). Ask the learner to install Bun 1.4.4 or later (https://bun.sh) so that \`bun\` is on the editor's PATH or in ~/.bun/bin and to reload the editor window, then call codebook_status again.`,
    ],
  })
  assert.deepEqual(programs.asked, [
    'bun',
    'bun',
    '/Users/learner/.bun/bin/bun',
  ])
})

// protects=a status call whose read of the remembered Bun's file fails outright (a permission error a stamp reader passes on) still answers with what Bun now is; fails_when=the failed read rejects the check, so status reports the read's error instead of Bun, or the remembered Bun is given again unverified; no_claim=which errors the real stamp reader passes on (it reads every failure as a missing file itself)
test('a remembered Bun whose file read fails is asked again at the next call', async () => {
  // Arrange
  let fileReadFails = false
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: async () => {
      if (fileReadFails)
        throw Object.assign(new Error('EACCES: permission denied'), {
          code: 'EACCES',
        })
      return '41203398:1790000000123456789:61734320'
    },
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  fileReadFails = true

  // Act
  const readiness = await checkBunTest('/opt/homebrew/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, { ready: true, missing: [], version: '1.4.5' })
  assert.deepEqual(programs.asked, ['bun', 'bun'])
})

// protects=status names the Bun a start would now use once the PATH's first bun changed while the remembered Bun's own file stayed the same (a bun installed into a PATH folder after ~/.bun/bin/bun was remembered, a version manager's shim switched to another release): a usable Bun is given again for 10 seconds at most; fails_when=the remembered answer is given again past its reuse time, so status keeps answering ready with the old release while the start is refused with the new one; no_claim=a change within the 10 seconds (the first call after them names it) or how real version managers switch
test('a usable Bun is asked again once it has been remembered for 10 seconds, so a too-old bun placed earlier on the PATH is named', async () => {
  // Arrange
  let clockMs = 0
  const answers: Record<string, () => Promise<string>> = {
    '/Users/learner/.bun/bin/bun': async () =>
      identity('1.4.5', '/Users/learner/.bun/bin/bun'),
  }
  const programs = scriptedPrograms(answers)
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: async () => '41203398:1790000000123456789:61734320',
    now: () => clockMs,
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  answers.bun = async () => identity('1.4.3', '/opt/homebrew/bin/bun')
  clockMs = 10_000

  // Act
  const readiness = await checkBunTest('/opt/homebrew/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) is 1.4.3. Ask the learner to update Bun to 1.4.4 or later (\`bun upgrade\`), then call codebook_status again.`,
    ],
    version: '1.4.3',
  })
  assert.deepEqual(programs.asked, [
    'bun',
    '/Users/learner/.bun/bin/bun',
    'bun',
  ])
})

// protects=a chat polling codebook_status starts no Bun at every call: until 10 seconds after the probe that found it, a usable Bun whose file is unchanged is given again without a probe; fails_when=the reuse time is shorter than 10 seconds, or ends at every call, so polls start Bun again and again; no_claim=the call after the reuse time (the test above)
test('a usable Bun is given again without a probe until it has been remembered for 10 seconds', async () => {
  // Arrange
  let clockMs = 0
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: async () => '41203398:1790000000123456789:61734320',
    now: () => clockMs,
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  clockMs = 9_999

  // Act
  const readiness = await checkBunTest('/opt/homebrew/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, { ready: true, missing: [], version: '1.4.5' })
  assert.deepEqual(programs.asked, ['bun'])
})

// Value: protects=a chat polling codebook_status while a usable Bun's probe after its reuse time takes longer than the status wait (a mise or asdf shim, a cold start during a build) still reads that Bun ready with its release, and reads what the probe found once it finished; fails_when=the call whose wait ends before that probe answers that Bun did not answer in time, so a working Bun reads not ready every 10 seconds, or the remembered Bun outlives a finished probe that found no Bun; why_new=the reuse-time tests answer their probe at once, so none waited past the status bound (adversarial native finding 5); seam=none; no_claim=how long a real shim takes, or a probe after a changed file or PATH (the remembered Bun answers for neither)
test('a remembered usable Bun reads ready with its release while its probe after the reuse time outlasts the wait, and not ready once that probe finds no Bun', async () => {
  // Arrange
  let clockMs = 0
  let failProbe: (error: Error) => void = () => undefined
  const answers: Record<string, () => Promise<string>> = {
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  }
  const programs = scriptedPrograms(answers)
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: async () => '41203398:1790000000123456789:61734320',
    waitMs: 100,
    now: () => clockMs,
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  answers.bun = () =>
    new Promise<string>((_answer, fail) => {
      failProbe = fail
    })
  clockMs = 10_000

  // Act
  const whileProbing = await withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )
  const pendingCall = withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )
  failProbe(missingProgram())
  const afterProbe = await pendingCall

  // Assert
  assert.deepEqual(whileProbing, {
    ready: true,
    missing: [],
    version: '1.4.5',
  })
  assert.deepEqual(afterProbe, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and no bun was found (the first bun on the editor's PATH, then ~/.bun/bin/bun). Ask the learner to install Bun 1.4.4 or later (https://bun.sh) so that \`bun\` is on the editor's PATH or in ~/.bun/bin and to reload the editor window, then call codebook_status again.`,
    ],
  })
  assert.deepEqual(programs.asked, [
    'bun',
    'bun',
    '/Users/learner/.bun/bin/bun',
  ])
})

// Value: protects=a home folder whose file system stops answering after the reuse time still reads as a Bun that did not answer in time once the new probe answered, instead of as the remembered Bun for as long as the read of the found Bun's file hangs; fails_when=the remembered Bun keeps answering after its new probe answered, so a hung file system reads ready for as long as it hangs; why_new=the remembered Bun answering while that probe runs is new (adversarial native finding 5), and this pins where that answer ends; seam=none; no_claim=a real network file system, or the probe's own deadline
test('once the probe after the reuse time answered, a hung read of the found Bun file reads as a Bun that did not answer in time', async () => {
  // Arrange
  let clockMs = 0
  let fileAnswers = true
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: () =>
      fileAnswers
        ? Promise.resolve('41203398:1790000000123456789:61734320')
        : new Promise<string | undefined>(() => {}),
    waitMs: 100,
    now: () => clockMs,
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  fileAnswers = false
  clockMs = 10_000

  // Act
  const readiness = await withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) did not answer \`bun -e\` within 0.1 seconds. Call codebook_status again; if Bun still does not answer, ask the learner to check that \`bun --version\` works in a terminal.`,
    ],
  })
  assert.deepEqual(programs.asked, ['bun', 'bun'])
})

// protects=a remembered Bun whose file system stopped answering holds one stat of its file and no probe, also once its reuse time ends: the calls after it wait for the check still reading the file instead of starting a lookup that would read the same file again; fails_when=the end of the reuse time starts a new lookup or a second read of the file while the first read still hangs; no_claim=reads of different files (each has its own read)
test('once the reuse time ends, a status call while the remembered Bun file read still hangs starts no probe and no second read', async () => {
  // Arrange
  let clockMs = 0
  let fileAnswers = true
  const reads: string[] = []
  const programs = scriptedPrograms({
    bun: async () => identity('1.4.5', '/opt/homebrew/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
    fileStampOf: (path) => {
      reads.push(path)
      return fileAnswers
        ? Promise.resolve('41203398:1790000000123456789:61734320')
        : new Promise<string | undefined>(() => {})
    },
    waitMs: 50,
    now: () => clockMs,
  })
  await checkBunTest('/opt/homebrew/bin', '/Users/learner')
  fileAnswers = false
  await withinBound(checkBunTest('/opt/homebrew/bin', '/Users/learner'), 5_000)
  clockMs = 10_000

  // Act
  const afterReuseTime = await withinBound(
    checkBunTest('/opt/homebrew/bin', '/Users/learner'),
    5_000,
  )

  // Assert
  assert.deepEqual(afterReuseTime, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) did not answer \`bun -e\` within 0.05 seconds. Call codebook_status again; if Bun still does not answer, ask the learner to check that \`bun --version\` works in a terminal.`,
    ],
  })
  assert.deepEqual(reads, ['/opt/homebrew/bin/bun', '/opt/homebrew/bin/bun'])
  assert.deepEqual(programs.asked, ['bun'])
})

// protects=a Bun that exists but fails at once is named with how it failed, so the learner is not sent to install Bun again; fails_when=the failure reads as no Bun found, as a slow Bun, or as ready; no_claim=which failures real Bun produces
test('a Bun that ends bun -e with an exit code makes the bun-test readiness name that exit code', async () => {
  // Arrange
  const programs = scriptedPrograms({
    bun: async () => {
      throw Object.assign(new Error('Command failed: bun -e'), { code: 1 })
    },
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })

  // Act
  const readiness = await checkBunTest('/usr/local/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) ended \`bun -e\` with exit code 1. Ask the learner to check that \`bun --version\` works in a terminal and to reinstall Bun 1.4.4 or later if it does not, then call codebook_status again.`,
    ],
  })
})

// protects=codebook_status never publishes a release longer than 64 characters that a bun wrapper on the PATH printed: the readiness names an unreadable release and carries no version; fails_when=the over-long release reads ready and reaches bunTest.version, or is quoted into missing; no_claim=the start's own refusal (requireBunTestRuntime's tests) or how long real releases are
test('a bun that reports a release longer than 64 characters makes the bun-test readiness name an unreadable release, without the release', async () => {
  // Arrange
  const programs = scriptedPrograms({
    bun: async () =>
      identity(`1.4.5-canary.${'1'.repeat(52)}`, '/opt/homebrew/bin/bun'),
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })

  // Act
  const readiness = await checkBunTest('/opt/homebrew/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the release of the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) could not be read. Ask the learner to check that \`bun --version\` prints a release in a terminal and to reinstall Bun 1.4.4 or later if it does not, then call codebook_status again.`,
    ],
  })
})

// protects=a program named bun that does not print Bun's identity (a wrapper's banner) is named as an unreadable Bun, never quoted and never ready; fails_when=the banner reads ready, is quoted into status, or reads as no Bun found; no_claim=every wrapper's output
test('a bun that prints no Bun identity makes the bun-test readiness name an unreadable release', async () => {
  // Arrange
  const programs = scriptedPrograms({
    bun: async () => 'sfw: wrapped bun\n',
  })
  const checkBunTest = createBunTestReadinessCheck({
    runProgram: programs.runProgram,
  })

  // Act
  const readiness = await checkBunTest('/usr/local/bin', '/Users/learner')

  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: [
      `node-test's adapter "bun-test" needs Bun 1.4.4 or later, and the release of the Bun found (the first bun on the editor's PATH, then ~/.bun/bin/bun) could not be read. Ask the learner to check that \`bun --version\` prints a release in a terminal and to reinstall Bun 1.4.4 or later if it does not, then call codebook_status again.`,
    ],
  })
})
