import assert from 'node:assert/strict'
import { symlink } from 'node:fs/promises'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { StudyError } from '../errors'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
import { createRustToolchainStatusCheck } from '../utils/createRustToolchainStatusCheck'
import { inspectRustVariables } from '../utils/inspectRustVariables'
import {
  planRustTestExecution,
  type RustTestExecutionPlan,
} from '../utils/planRustTestExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { createRustSpawner } from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  rustConfiguration,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** Plans the declaration against the fixture workspace with a fake Cargo; returns the plan or what it threw, and the fake Cargo. */
async function planWith(
  workspace: RustWorkspace,
  configuration: RustTestConfiguration,
) {
  const cargo = createRustSpawner(workspace)
  let plan: RustTestExecutionPlan | undefined
  let failure: unknown
  try {
    plan = await planRustTestExecution(
      workspace.root,
      'cargo',
      configuration,
      new AbortController().signal,
      { spawner: cargo.spawner, clock: createLibraryClock(), env: {} },
    )
  } catch (error) {
    failure = error
  }
  return { plan, failure, cargo }
}

/** An additional stop in the fixture's test module, at `line` of the file spelled `path`, reading the type of `typo`. */
function additionalStopAt(
  workspace: RustWorkspace,
  path: string,
  line: number,
): NonNullable<RustTestConfiguration['additionalStops']>[number] {
  return {
    path,
    hash: workspace.hash('crates/types/src/levenshtein.rs'),
    line,
    column: 13,
    anchorIndex: 0,
    inspections: [{ path: 'typo', mode: 'type', required: true }],
  }
}

// ------------------------------------------------------------------ two stops on one line

// protects=two declared stops on one line of one file are refused before any Cargo command runs, naming both stops and the line, since a line binds one breakpoint and the first stop would be listed as never reached although it ran; fails_when=the declaration is planned, refused under another code or reason, or Cargo runs first; no_claim=the recovery text of RUST_TEST_SOURCE_REFUSED
test('two declared stops on one line of one file are refused before Cargo runs', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const configuration = rustConfiguration(workspace, {
    additionalStops: [
      additionalStopAt(workspace, 'crates/types/src/levenshtein.rs', 18),
    ],
  })

  // Act
  const { plan, failure, cargo } = await planWith(workspace, configuration)

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.deepEqual(failure.details, {
    reason: 'stop-file',
    sideEffects: 'none',
    path: 'crates/types/src/levenshtein.rs',
    line: 18,
  })
  assert.equal(
    failure.message,
    'Stops 0 and 1 both pause at line 18 of "crates/types/src/levenshtein.rs". A line holds one stop: declare the line once and put the inspections of both stops in that stop. Nothing was built or run.',
  )
  assert.equal(cargo.requests.length, 0)
})

// protects=two stops that spell one file two ways (a symlink inside the repository) on one line are refused like the same spelling, naming the file by its real path; fails_when=the check compares declared spellings, so the second spelling is planned; no_claim=hard links (one file with two real paths)
test('two declared stops on one line of one file spelled two ways are refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await symlink(
    workspace.file('crates/types/src/levenshtein.rs'),
    workspace.file('crates/types/src/typo_alias.rs'),
  )
  const configuration = rustConfiguration(workspace, {
    additionalStops: [
      additionalStopAt(workspace, 'crates/types/src/typo_alias.rs', 18),
    ],
  })

  // Act
  const { plan, failure, cargo } = await planWith(workspace, configuration)

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'stop-file')
  assert.equal(
    failure.message,
    'Stops 0 and 1 both pause at line 18 of "crates/types/src/levenshtein.rs". A line holds one stop: declare the line once and put the inspections of both stops in that stop. Nothing was built or run.',
  )
  assert.equal(cargo.requests.length, 0)
})

// protects=two stops on different lines of one file are planned, each its own stop; fails_when=the one-stop-per-line check refuses a file with two stops; no_claim=none beyond protects
test('two declared stops on different lines of one file are both planned', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const configuration = rustConfiguration(workspace, {
    additionalStops: [
      additionalStopAt(workspace, 'crates/types/src/levenshtein.rs', 19),
    ],
  })

  // Act
  const { plan, failure } = await planWith(workspace, configuration)

  // Assert
  assert.ok(plan, String(failure))
  assert.deepEqual(
    plan.stops.map(({ index, declaredPath, line }) => ({
      index,
      declaredPath,
      line,
    })),
    [
      { index: 0, declaredPath: 'crates/types/src/levenshtein.rs', line: 18 },
      { index: 1, declaredPath: 'crates/types/src/levenshtein.rs', line: 19 },
    ],
  )
})

// ------------------------------------------------------------------ toolchain probe errors

// protects=a toolchain probe that throws a system error whose message holds a private path (a failed mkdtemp under the learner's home) gives codebook_status a sentence with the system error name only; fails_when=the error's message or any path reaches the missing sentence; no_claim=errors of the run's own preparation
test('a toolchain probe error with a private path gives codebook_status its system error name only', async () => {
  // Arrange
  const check = createRustToolchainStatusCheck({
    probe: async () => {
      throw Object.assign(
        new Error("EACCES: permission denied, mkdtemp '/Users/ada/tmp/x'"),
        { code: 'EACCES' },
      )
    },
    now: () => 0,
  })

  // Act
  const status = await check()

  // Assert
  assert.equal(status.ready, false)
  assert.deepEqual(status.missing, [
    'Codebook could not check the Rust toolchain (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) because of system error EACCES; nothing was run. Call codebook_status again.',
  ])
  assert.equal(JSON.stringify(status).includes('/Users/'), false)
})

// protects=a toolchain probe that throws an error with no system error name gives codebook_status "an unexpected error" and none of the error's message; fails_when=the message (here a private path) reaches the missing sentence; no_claim=none beyond protects
test('a toolchain probe error without a system error name reads as an unexpected error', async () => {
  // Arrange
  const check = createRustToolchainStatusCheck({
    probe: async () => {
      throw new Error('/Users/ada/tmp/x could not be created')
    },
    now: () => 0,
  })

  // Act
  const status = await check()

  // Assert
  assert.deepEqual(status.missing, [
    'Codebook could not check the Rust toolchain (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) because of an unexpected error; nothing was run. Call codebook_status again.',
  ])
})

// protects=a code that is no system error name (text a library put there) is never named, so a path in it cannot reach codebook_status; fails_when=any string code is copied into the sentence; no_claim=none beyond protects
test('a toolchain probe error whose code is no system error name reads as an unexpected error', async () => {
  // Arrange
  const check = createRustToolchainStatusCheck({
    probe: async () => {
      throw Object.assign(new Error('probe failed'), {
        code: '/Users/ada/tmp/x',
      })
    },
    now: () => 0,
  })

  // Act
  const status = await check()

  // Assert
  assert.deepEqual(status.missing, [
    'Codebook could not check the Rust toolchain (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) because of an unexpected error; nothing was run. Call codebook_status again.',
  ])
})

// ------------------------------------------------------------------ a name bound twice

/** A `variables` reader over the given lists by reference that records each reference it was asked for. */
function readerOf(
  variablesByReference: Record<number, DebugProtocol.Variable[]>,
) {
  const requested: number[] = []
  const read = async (reference: number) => {
    requested.push(reference)
    return variablesByReference[reference] ?? []
  }
  return { read, requested }
}

/** The Locals scope at reference 1 and the Arguments scope at reference 2. */
const LOCALS_AND_ARGUMENTS: DebugProtocol.Scope[] = [
  { name: 'Locals', variablesReference: 1, expensive: false },
  { name: 'Arguments', variablesReference: 2, expensive: false },
]

// protects=a name the frame binds twice (`let input = input.trim();`), which the debugger lists as two entries of that exact name, reads unavailable instead of the first binding's value; fails_when=the first or the last entry's value becomes the fact; no_claim=how a real lldb-dap names shadowed bindings
test('a declared name the scope lists twice reads unavailable', async () => {
  // Arrange
  const reader = readerOf({
    1: [
      {
        name: 'input',
        value: '"  Ada  "',
        type: '&str',
        variablesReference: 0,
      },
      { name: 'input', value: '"Ada"', type: '&str', variablesReference: 0 },
    ],
  })

  // Act
  const result = await inspectRustVariables(
    reader.read,
    LOCALS_AND_ARGUMENTS,
    [{ path: 'input', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result, { facts: [], unavailable: ['value:input'] })
})

// protects=a name Locals lists twice is not read from Arguments either, where only the first binding (the argument) is listed; fails_when=the walk goes on to the next scope and the argument's old value becomes the fact; no_claim=a name only Arguments lists (read there)
test('a declared name Locals lists twice is not read from Arguments', async () => {
  // Arrange
  const reader = readerOf({
    1: [
      { name: 'input', value: '"Ada"', type: '&str', variablesReference: 0 },
      { name: 'input', value: '"ada"', type: '&str', variablesReference: 0 },
    ],
    2: [
      {
        name: 'input',
        value: '"  Ada  "',
        type: '&str',
        variablesReference: 0,
      },
    ],
  })

  // Act
  const result = await inspectRustVariables(
    reader.read,
    LOCALS_AND_ARGUMENTS,
    [{ path: 'input', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result, { facts: [], unavailable: ['value:input'] })
  assert.deepEqual(reader.requested, [1])
})

// protects=a debugger that names each binding of a shadowed name `name @ file:line` gives no entry of the declared name, so the name reads unavailable; fails_when=a suffixed entry is taken for the declared name; no_claim=none beyond protects
test('a declared name the debugger lists only with a line suffix reads unavailable', async () => {
  // Arrange
  const reader = readerOf({
    1: [
      {
        name: 'input @ src/lib.rs:2',
        value: '"  Ada  "',
        type: '&str',
        variablesReference: 0,
      },
      {
        name: 'input @ src/lib.rs:3',
        value: '"Ada"',
        type: '&str',
        variablesReference: 0,
      },
    ],
  })

  // Act
  const result = await inspectRustVariables(
    reader.read,
    LOCALS_AND_ARGUMENTS,
    [{ path: 'input', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result, { facts: [], unavailable: ['value:input'] })
})
