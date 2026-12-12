import assert from 'node:assert/strict'
import { symlink } from 'node:fs/promises'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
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
