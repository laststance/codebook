import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RUST_BUILD_TIMEOUT_MS } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type {
  BuildProcess,
  BuildProcessExit,
  BuildSpawner,
  BuildSpawnRequest,
} from '../utils/buildProcessTypes'
import {
  runRustCommand,
  type RunRustCommandOptions,
} from '../utils/runRustCommand'

import { createLibraryClock } from './utils/libraryRouteFixture'

/** What a scripted fake process can do. */
type FakeCommand = {
  stdout(text: string): void
  stderr(text: string): void
  exit(code: number): void
}

/**
 * A fake spawner of one command; `onSpawn` scripts it, and `endsOn` says which signal ends its tree.
 * @returns The spawner, its requests and the signals it received.
 */
function fakeSpawner(
  onSpawn: (command: FakeCommand) => void,
  options: {
    endsOn?: 'SIGTERM' | 'SIGKILL' | 'never'
    exitLeavesTree?: boolean
  } = {},
) {
  const requests: BuildSpawnRequest[] = []
  const signals: string[] = []
  const spawner: BuildSpawner = (request) => {
    requests.push(request)
    let treeIsGone = false
    let resolveExit = (_status: BuildProcessExit): void => undefined
    let resolveTree = (): void => undefined
    const exited = new Promise<BuildProcessExit>(
      (resolve) => (resolveExit = resolve),
    )
    const treeGone = new Promise<void>((resolve) => (resolveTree = resolve))
    const endTree = (): void => {
      treeIsGone = true
      resolveTree()
    }
    const command: BuildProcess = {
      exited,
      treeGone,
      isTreeGone: () => treeIsGone,
      signalTree(signal) {
        signals.push(signal)
        if (signal !== (options.endsOn ?? 'SIGTERM')) return
        resolveExit({ code: null, signal })
        endTree()
      },
    }
    onSpawn({
      stdout: (text) => request.onOutput(text, 'stdout'),
      stderr: (text) => request.onOutput(text, 'stderr'),
      exit(code) {
        resolveExit({ code, signal: null })
        // A leader that exits while a child it started still runs leaves its tree behind.
        if (!options.exitLeavesTree) endTree()
      },
    })
    return command
  }
  return { spawner, requests, signals }
}

/** The options of one `cargo --version`-like command with the given spawner, clock and signal. */
function commandOptions(
  overrides: Partial<RunRustCommandOptions> & { lines?: string[] },
): RunRustCommandOptions {
  const lines = overrides.lines ?? []
  return {
    executable: 'cargo',
    arguments: ['metadata', '--no-deps'],
    cwd: '/repo',
    environment: { PATH: '/usr/bin' },
    timeoutMs: RUST_BUILD_TIMEOUT_MS,
    signal: new AbortController().signal,
    maxLineBytes: 64,
    maxStdoutBytes: 256,
    onStdoutLine: (line) => lines.push(line),
    clock: createLibraryClock(),
    ...overrides,
  }
}

// protects=a command whose run was already cancelled is never spawned (no Cargo process for a stopped run); fails_when=the pre-spawn abort check is removed; no_claim=cancellation after the spawn
test('a command of a cancelled run starts no process', async () => {
  // Arrange
  const controller = new AbortController()
  controller.abort()
  const fake = fakeSpawner((command) => command.exit(0))

  // Act
  const end = await runRustCommand(
    commandOptions({ spawner: fake.spawner, signal: controller.signal }),
  )

  // Assert
  assert.equal(end.ending, 'cancelled')
  assert.equal(end.treeEnded, true)
  assert.equal(fake.requests.length, 0)
})

// protects=Cargo's JSON messages split across output chunks arrive as whole lines, CRLF trimmed, and a last line without newline still arrives; fails_when=chunks are delivered unframed or the final remainder is dropped; no_claim=multi-byte characters split by the OS (the real spawner decodes UTF-8 first)
test('stdout lines split across chunks arrive whole and in order', async () => {
  // Arrange
  const lines: string[] = []
  const fake = fakeSpawner((command) => {
    command.stdout('{"reason":"compil')
    command.stdout('er-artifact"}\r\n{"reason":')
    command.stdout('"build-finished"}\nlast line')
    command.exit(0)
  })

  // Act
  const end = await runRustCommand(
    commandOptions({ spawner: fake.spawner, lines, maxStdoutBytes: 1024 }),
  )

  // Assert
  assert.equal(end.ending, 'exited')
  assert.deepEqual(lines, [
    '{"reason":"compiler-artifact"}',
    '{"reason":"build-finished"}',
    'last line',
  ])
})

// protects=one stdout line over its byte bound ends the command and its tree instead of buffering without limit; fails_when=the per-line bound is not enforced or the tree is left running; no_claim=the bound values Cargo calls use
test('a stdout line over its bound ends the command and its process tree', async () => {
  // Arrange
  const lines: string[] = []
  const fake = fakeSpawner((command) => command.stdout(`${'x'.repeat(65)}\n`))

  // Act
  const end = await runRustCommand(
    commandOptions({ spawner: fake.spawner, lines }),
  )

  // Assert
  assert.equal(end.ending, 'stdout-limit')
  assert.equal(end.treeEnded, true)
  assert.deepEqual(fake.signals, ['SIGTERM'])
  assert.deepEqual(lines, [])
})

// protects=a partial line that grows past the bound without a newline also ends the command; fails_when=only complete lines are measured; no_claim=memory use itself
test('an unterminated stdout line growing past its bound ends the command', async () => {
  // Arrange
  const fake = fakeSpawner((command) => {
    command.stdout('x'.repeat(40))
    command.stdout('x'.repeat(40))
  })

  // Act
  const end = await runRustCommand(commandOptions({ spawner: fake.spawner }))

  // Assert
  assert.equal(end.ending, 'stdout-limit')
})

// protects=the whole stdout of a command is bounded, so many small lines cannot exhaust the extension host; fails_when=the total bound is not enforced; no_claim=the bound values Cargo calls use
test('stdout over its total bound ends the command', async () => {
  // Arrange
  const lines: string[] = []
  const fake = fakeSpawner((command) => {
    for (let index = 0; index < 30; index++) command.stdout('0123456789\n')
  })

  // Act
  const end = await runRustCommand(
    commandOptions({ spawner: fake.spawner, lines }),
  )

  // Assert
  assert.equal(end.ending, 'stdout-limit')
  assert.ok(lines.length < 30, `all ${lines.length} lines were delivered`)
})

// protects=a command past its time budget is reported as timeout and its process tree is ended; fails_when=the command waits on or the tree is left running; no_claim=the real budget (a fake clock moves)
test('a command past its time budget ends its tree and reads timeout', async () => {
  // Arrange
  const clock = createLibraryClock()
  const fake = fakeSpawner(() => undefined)
  const ending = runRustCommand(
    commandOptions({ spawner: fake.spawner, clock, timeoutMs: 15_000 }),
  )

  // Act
  await clock.advance(15_000)
  const end = await ending

  // Assert
  assert.equal(end.ending, 'timeout')
  assert.equal(end.treeEnded, true)
  assert.deepEqual(fake.signals, ['SIGTERM'])
})

// protects=a run stopped while its Cargo call runs ends that call's tree and reports cancelled; fails_when=the abort is not heard after the spawn; no_claim=the real process group
test('a cancellation during the command ends its tree and reads cancelled', async () => {
  // Arrange
  const controller = new AbortController()
  const fake = fakeSpawner(() => undefined)
  const ending = runRustCommand(
    commandOptions({ spawner: fake.spawner, signal: controller.signal }),
  )
  await waitUntil(
    () => fake.requests.length === 1,
    'the command spawned',
    2_000,
  )

  // Act
  controller.abort()
  const end = await ending

  // Assert
  assert.equal(end.ending, 'cancelled')
  assert.equal(end.treeEnded, true)
  assert.deepEqual(fake.signals, ['SIGTERM'])
})

// protects=a tree that survives SIGTERM and SIGKILL is reported unconfirmed, never as ended; fails_when=treeEnded is true while members remain; no_claim=the real kill grace
test('a tree that outlives both signals reads as not ended', async () => {
  // Arrange
  const clock = createLibraryClock()
  const controller = new AbortController()
  const fake = fakeSpawner(() => undefined, { endsOn: 'never' })
  const ending = runRustCommand(
    commandOptions({ spawner: fake.spawner, clock, signal: controller.signal }),
  )
  await waitUntil(
    () => fake.requests.length === 1,
    'the command spawned',
    2_000,
  )

  // Act
  controller.abort()
  await waitUntil(() => fake.signals.length === 1, 'the SIGTERM', 2_000)
  await clock.advance(5_000)
  await waitUntil(() => fake.signals.length === 2, 'the SIGKILL', 2_000)
  await clock.advance(5_000)
  const end = await ending

  // Assert
  assert.deepEqual(fake.signals, ['SIGTERM', 'SIGKILL'])
  assert.equal(end.ending, 'cancelled')
  assert.equal(end.treeEnded, false)
})

// protects=an error message quotes the words of a tool that colors its output (`[term] color = "always"`), and a rule that looks for `error` at a line's start finds it; fails_when=color codes stay in the kept lines
test('the last lines of a command that colors its output read without the color codes', async () => {
  // Arrange
  const { spawner } = fakeSpawner((command) => {
    command.stderr(
      '\u001b[1m\u001b[92m   Compiling\u001b[0m app v0.1.0\n\u001b[K\n\u001b[1m\u001b[91merror\u001b[0m: no feature\n',
    )
    command.exit(101)
  })

  // Act
  const end = await runRustCommand(commandOptions({ spawner }))

  // Assert
  assert.deepEqual(end.stderrTail, [
    '   Compiling app v0.1.0',
    'error: no feature',
  ])
})

// protects=a leader that exits while its children run has its leftover tree ended before the command reports, and stderr stays apart from the stdout records; fails_when=leftovers are not signalled or stderr leaks into stdout lines; no_claim=the masking rules of the stderr tail
test('a leader that exits with children left has its tree ended and stderr kept apart', async () => {
  // Arrange
  const lines: string[] = []
  const fake = fakeSpawner(
    (command) => {
      command.stderr('warning: unused variable `typo`\n')
      command.stdout('{"reason":"build-finished"}\n')
      command.exit(0)
    },
    { exitLeavesTree: true },
  )

  // Act
  const end = await runRustCommand(
    commandOptions({ spawner: fake.spawner, lines }),
  )

  // Assert
  assert.equal(end.ending, 'exited')
  assert.deepEqual(fake.signals, ['SIGTERM'])
  assert.deepEqual(lines, ['{"reason":"build-finished"}'])
  assert.deepEqual(end.stderrTail, ['warning: unused variable `typo`'])
})
