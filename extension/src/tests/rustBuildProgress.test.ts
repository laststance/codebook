import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestHistorySink } from '../rustTestHistorySink'
import { buildAndVerifyRustTestBinary } from '../utils/buildRustTestBinary'
import { createBuildSpawner } from '../utils/createBuildSpawner'
import { createCargoBuildReader } from '../utils/createCargoBuildReader'
import { describeRustTestViewStatus } from '../utils/describeRustTestViewStatus'
import { projectRustTestState } from '../utils/projectRustTestState'

import { createLibraryClock } from './utils/libraryRouteFixture'
import {
  createRustSpawner,
  rustCommandKind,
  type RustProcessControl,
} from './utils/rustCommandSpawner'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  rustPlan,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** Cargo's bar as Cargo 1.100 writes it without a terminal: padded with blanks, ended by a carriage return alone. */
const bar = (done: number, total: number, crates: string): string =>
  `    Building [=====>                   ] ${done}/${total}: ${crates}          \r`

/** Reads chunks with a fresh reader and collects what it tells. */
function readChunks(chunks: readonly string[]) {
  const lines: string[] = []
  const states: string[] = []
  const reader = createCargoBuildReader({
    onLine: (line) => lines.push(line),
    onState: (state) => states.push(state),
  })
  const kept = chunks.map((chunk) => reader.read(chunk)).join('') + reader.end()
  return { lines, states, kept, last: reader.state() }
}

/** Starts a build of the fixture's test on a clock the test moves; `control` writes as Cargo. */
async function startBuild(workspace: RustWorkspace) {
  let control: RustProcessControl | undefined
  const cargo = createRustSpawner(workspace, {
    build: (started) => {
      control = started
    },
  })
  const clock = createLibraryClock()
  let outcome: unknown = 'building'
  const building = buildAndVerifyRustTestBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    rustPlan(workspace),
    new AbortController().signal,
    { spawner: cargo.spawner, clock, env: {}, platform: 'linux' },
  ).then(
    () => (outcome = 'built'),
    (error: unknown) => (outcome = error),
  )
  await waitUntil(() => control !== undefined, 'the build started', 5_000)
  assert.ok(control)
  return { cargo, clock, control, building, outcome: () => outcome }
}

// protects=the learner of a first build sees how far it is, and the compiler's lines keep their place in an error message; fails_when=the bar's numbers are not read, or a bar is kept as text and pushes them out
test("Cargo's bar becomes the state of the build and stays out of its kept lines", () => {
  // Act
  const { lines, states, kept } = readChunks([
    '    Updating crates.io index\n   Compiling proc-macro2 v1.0.101\n',
    bar(0, 390, 'proc-macro2(build.rs)'),
    bar(143, 390, 'clay-util, kiln-core(build)'),
    '   Compiling kiln-cli v0.3.2 (/repo/crates/kiln-cli)\n',
    bar(143, 390, 'kiln-cli'),
    'error: could not compile `kiln-cli` (lib) due to 1 previous error',
  ])

  // Assert
  assert.deepEqual(states, [
    'Updating crates.io index',
    'Compiling proc-macro2 v1.0.101',
    'Compiling 0 of 390',
    'Compiling 143 of 390',
  ])
  assert.deepEqual(lines, [
    '    Updating crates.io index',
    '   Compiling proc-macro2 v1.0.101',
    '   Compiling kiln-cli v0.3.2 (/repo/crates/kiln-cli)',
    'error: could not compile `kiln-cli` (lib) due to 1 previous error',
  ])
  assert.equal(
    kept,
    '    Updating crates.io index\n   Compiling proc-macro2 v1.0.101\n   Compiling kiln-cli v0.3.2 (/repo/crates/kiln-cli)\nerror: could not compile `kiln-cli` (lib) due to 1 previous error',
  )
})

// protects=a build that stands still because the editor's Rust extension holds Cargo's lock says so; fails_when=the count from before the wait stays, or the line about the lock stays after it
test('a wait for the lock of another Cargo is the state until the count goes on', () => {
  // Act
  const { states } = readChunks([
    bar(12, 390, 'syn'),
    '    Blocking waiting for file lock on build directory\n',
    bar(13, 390, 'syn'),
  ])

  // Assert
  assert.deepEqual(states, [
    'Compiling 12 of 390',
    'Blocking waiting for file lock on build directory',
    'Compiling 13 of 390',
  ])
})

// protects=a bar cut anywhere by the pipe is read once and whole; other bars (a download's bytes, Cargo's own cleaning) are no count; fails_when=chunks are read one by one, or any two numbers with a slash count
test('a bar split across chunks counts once and other bars do not count', () => {
  // Act
  const { states } = readChunks([
    '    Fetching [=====>          ]  45.21%, (100/300) resolving deltas\r',
    '    Building [==>  ] 14',
    '3/390: syn\r    Building [==',
    '=> ] 144/390: syn\r',
    '[===> ] 145/390\r',
  ])

  // Assert
  assert.deepEqual(states, [
    'Compiling 143 of 390',
    'Compiling 144 of 390',
    'Compiling 145 of 390',
  ])
})

// protects=the count of a learner whose Cargo colors everything (`[term] color = "always"`); fails_when=the bar's words are looked for before its colors are removed
test('a colored bar counts like a plain one', () => {
  // Act
  const { states, kept } = readChunks([
    '\u001b[1m\u001b[92m    Building\u001b[0m [=====>          ] 143/390: syn          \r',
  ])

  // Assert
  assert.deepEqual(states, ['Compiling 143 of 390'])
  assert.equal(kept, '')
})

// protects=an error whose line end is cut by the pipe between its two characters stays in the message the learner reads; fails_when=a carriage return at the end of a chunk is always taken for a bar's
test('a line whose CRLF is split across chunks is kept', () => {
  // Act
  const { lines, kept } = readChunks([
    'error: example failure\r',
    '\nerror: second\r\n',
    'error: last\r',
  ])

  // Assert
  assert.deepEqual(lines, [
    'error: example failure',
    'error: second',
    'error: last',
  ])
  assert.equal(kept, 'error: example failure\nerror: second\nerror: last')
})

// protects=a build script that prints a credential does not show it in the pane, and a warning (a vendored workspace can bring one for each of its manifests) is no state of the build; fails_when=Cargo's lines go on unmasked, a terminal sequence reaches the pane, or a line of drawn code reads as the state
test("a credential or a terminal sequence in Cargo's lines reaches no reader", () => {
  // Arrange
  const token = `ghp_${'x'.repeat(36)}`

  // Act
  const { lines, states } = readChunks([
    `warning: app@0.1.0: \u001b]0;title\u0007token ${token}\n`,
    '  | ^^^^^^^^\n',
  ])

  // Assert
  assert.deepEqual(lines, [
    'warning: app@0.1.0: token [masked]',
    '  | ^^^^^^^^',
  ])
  assert.deepEqual(states, [])
})

// protects=a first build of several hundred crates is not cut off while Cargo works (it can take many minutes on a small machine); fails_when=the build has only one short limit, or output does not extend the wait
test('a build that keeps writing goes on far past the silence limit', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const build = await startBuild(workspace)

  // Act
  for (let step = 1; step <= 4; step += 1) {
    await build.clock.advance(290_000)
    build.control.stderr(bar(step, 390, 'syn'))
  }

  // Assert
  assert.equal(build.outcome(), 'building')
  build.control.exit(101)
  await build.building
})

// protects=a build that hangs, or waits for a lock nobody releases, ends and says where it stood; fails_when=only the overall limit counts, or the failure does not name the state
test('a build in which Cargo writes nothing for five minutes ends and says where it stood', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const build = await startBuild(workspace)
  build.control.stderr(bar(143, 390, 'kiln-cli'))

  // Act
  await build.clock.advance(299_999)
  const beforeLimit = build.outcome()
  await build.clock.advance(1)
  await build.building
  const failure = build.outcome()

  // Assert
  assert.equal(beforeLimit, 'building')
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    'Cargo test compilation was ended because Cargo wrote nothing for 300 s. It stood at: Compiling 143 of 390. The test did not run.',
  )
  assert.deepEqual(failure.details, {
    reason: 'timeout',
    limit: 'silence',
    buildState: 'Compiling 143 of 390',
    cleanupConfirmed: true,
  })
  assert.deepEqual(build.cargo.signals, [{ kind: 'build', signal: 'SIGTERM' }])
})

// protects=a build that writes for ever ends at the overall limit of 20 minutes; fails_when=output extends that limit too
test('a build that never stops writing ends after twenty minutes', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const build = await startBuild(workspace)

  // Act
  for (let step = 1; step <= 4; step += 1) {
    await build.clock.advance(299_999)
    build.control.stderr(bar(step, 390, 'syn'))
  }
  const beforeLimit = build.outcome()
  await build.clock.advance(4)
  await build.building
  const failure = build.outcome()

  // Assert
  assert.equal(beforeLimit, 'building')
  assert.ok(failure instanceof StudyError)
  assert.equal(
    failure.message,
    'Cargo test compilation timed out after 1200 s. It stood at: Compiling 4 of 390. The test did not run.',
  )
  assert.equal(failure.details?.limit, 'whole-build')
})

/** A history that keeps the kinds of its reports. */
function countingHistory() {
  const kinds: string[] = []
  const sink: RustTestHistorySink = {
    output: (_elapsedMs, _channel, text) => kinds.push(`output ${text}`),
    target: () => kinds.push('target'),
    stop: () => kinds.push('stop'),
    end: () => kinds.push('end'),
    flush: () => undefined,
  }
  return { kinds, sink }
}

// protects=the learner no longer looks at an empty pane for minutes, the chat can tell how far the build is, and the replay holds the test's output alone; fails_when=the lines or the count miss the terminal, the count misses the run resource or the status bar, or Cargo's lines enter the output tail or the history
test('a build shows its lines and count in the terminal, the run resource and the status bar, and nowhere in the recording', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const history = countingHistory()
  let control: RustProcessControl | undefined
  const harness = rustTestRunHarness(workspace, {
    history: history.sink,
    scripts: {
      build: (started) => {
        control = started
      },
    },
  })
  const preparing = harness.run.prepare()
  await waitUntil(() => control !== undefined, 'the build started', 5_000)

  // Act
  control?.stderr('   Compiling syn v3.0.1\n')
  control?.stderr(bar(143, 390, 'syn'))
  control?.stderr('   Compiling kiln-cli v0.3.2\n')
  const view = harness.run.view()
  const resource = projectRustTestState({
    instanceId: 'instance',
    runId: 'run',
    view,
    itemId: undefined,
    controllable: true,
    stopped: false,
    ending: false,
    hasError: false,
    sanitize: (text) => text,
  })
  const written = harness.terminals[0]?.written.join('')
  control?.exit(101)
  await preparing.catch(() => undefined)

  // Assert
  assert.equal(resource.state, 'building')
  assert.equal(resource.rustTest?.buildState, 'Compiling 143 of 390')
  assert.equal(describeRustTestViewStatus(view), 'Compiling 143 of 390')
  assert.equal(
    written,
    [
      '   Compiling syn v3.0.1\r\n',
      'Compiling 143 of 390',
      '\r\u001b[2K   Compiling kiln-cli v0.3.2\r\nCompiling 143 of 390',
    ].join(''),
  )
  assert.deepEqual(view.outputTail, [])
  assert.deepEqual(history.kinds, ['end'])
  assert.equal(harness.run.view().buildState, undefined)
})

// protects=a stopped run leaves no line that says it still compiles, in a terminal that stays with the window; fails_when=only a build that ends by itself takes the count back
test('a run stopped during its build takes the count back from the terminal', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  let control: RustProcessControl | undefined
  const harness = rustTestRunHarness(workspace, {
    scripts: {
      build: (started) => {
        control = started
      },
    },
  })
  const preparing = harness.run.prepare()
  await waitUntil(() => control !== undefined, 'the build started', 5_000)
  control?.stderr('   Compiling syn v3.0.1\n')
  control?.stderr(bar(143, 390, 'syn'))

  // Act
  await harness.run.stop()
  await preparing.catch(() => undefined)

  // Assert
  assert.equal(harness.run.view().state, 'stopped')
  assert.equal(
    harness.terminals[0]?.written.join(''),
    '   Compiling syn v3.0.1\r\nCompiling 143 of 390\r\u001b[2K',
  )
})

// protects=no part of a private folder reaches the chat or the status bar, however long the line is; fails_when=the line is cut before its folders are hidden, so half a path is no longer known as one
test('a long line of Cargo hides the private folders before it is cut', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const root = `/Users/learner/${'deep/'.repeat(28)}repo`
  let control: RustProcessControl | undefined
  const harness = rustTestRunHarness(workspace, {
    privateRoots: { workspace: root, storage: [] },
    scripts: {
      build: (started) => {
        control = started
      },
    },
  })
  const preparing = harness.run.prepare()
  await waitUntil(() => control !== undefined, 'the build started', 5_000)

  // Act
  control?.stderr(`   Compiling engine-lock v0.1.0 (${root}/vendor/engine)\n`)
  const { buildState } = harness.run.view()
  control?.stderr(`   Compiling huge v0.1.0 (${root}/${'x'.repeat(4_000)})\n`)
  const afterHugeLine = harness.run.view().buildState
  control?.exit(101)
  await preparing.catch(() => undefined)

  // Assert
  assert.equal(
    buildState,
    'Compiling engine-lock v0.1.0 (<workspace>/vendor/engine)',
  )
  assert.equal(afterHugeLine, buildState)
})

// protects=a declared folder without a Cargo.toml is the declaration's mistake, with its own recovery, and not a missing toolchain; fails_when=the toolchain check of a start answers for it with PREREQUISITE_MISSING
test('a run whose cargoFolder is wrong fails as cargo-folder-invalid', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    configuration: { cargoFolder: 'packages/web' },
    hasRootManifest: false,
  })

  // Act
  await harness.run.prepare().catch(() => undefined)

  // Assert
  const { runFailure } = harness.run.view()
  assert.equal(runFailure?.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(runFailure?.details?.reason, 'cargo-folder-invalid')
  assert.deepEqual(harness.cargo.requests, [])
})

// protects=Stop during a first build answers at once and leaves no compiler behind; fails_when=the group of Cargo is not ended, or the stop waits for the build
test('a stop during a real build ends Cargo and what it started', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const pidFile = workspace.file('rustc.pid')
  const cargo = workspace.file('cargo.sh')
  await writeFile(
    cargo,
    `#!/bin/sh\nsleep 300 &\necho $! > "${pidFile}"\nprintf '    Building [=> ] 1/390: syn\\r' >&2\nwait\n`,
    { mode: 0o755 },
  )
  let group: number | undefined
  const harness = rustTestRunHarness(workspace, {
    wrapSpawner: (fake) => (request) => {
      if (rustCommandKind(request) !== 'build') return fake(request)
      const started = createBuildSpawner({
        ...request,
        executable: cargo,
        arguments: [],
      })
      group = started.pid
      return started
    },
  })
  // A failed expectation below must not leave the real processes behind.
  context.after(async () => {
    await harness.run.stop()
  })
  const preparing = harness.run.prepare()
  await waitUntil(
    () => harness.run.view().buildState === 'Compiling 1 of 390',
    'the real build wrote its count',
    10_000,
  )
  const compiler = Number(await readFile(pidFile, 'utf8'))

  // Act
  // The run's clocks stand still, so only the end of the real processes lets the stop answer.
  await harness.run.stop()
  await preparing

  // Assert
  assert.equal(harness.run.view().state, 'stopped')
  assert.equal(harness.run.view().cleanupConfirmed, true)
  assert.ok(group)
  for (const pid of [-group, compiler])
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})
