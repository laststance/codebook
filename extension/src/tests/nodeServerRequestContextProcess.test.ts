import assert from 'node:assert/strict'
import {
  copyFile,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'
import { createOwnedNodeServerRun } from '../ownedNodeServerRun'
import type { NodeServerRuntime } from '../runtime'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'

import { freeLoopbackPort } from './utils/freeLoopbackPort'
import {
  realNodeServerDependencies,
  untilView,
} from './utils/realNodeServerDependencies'
import { removeTestFolder } from './utils/removeTestFolder'

/** The test-only request-context server as compiled beside this test; it never ships. */
const FIXTURE_SERVER = join(
  __dirname,
  'fixtures/node-server/requestContextServer.js',
)

/** How long one real-process test may run, its server's start and stop included, before it fails. */
const PROCESS_TEST_TIMEOUT_MS = 60_000

/** The sign-in of the fixture's `/sign-in` route; the fixture reads none of its fields. */
const SIGN_IN = {
  path: '/sign-in',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner' as const,
}

/** The states a run reads once its stop settled one way or the other. */
const SETTLED_STATES = new Set(['paused', 'unattributed', 'request-failed'])

/**
 * Builds a run of the request-context fixture server in a new repository folder; the folder and the server are ended after the test, also when it fails.
 * @param t - The test.
 * @param options - The fixture's mode, the declared request, whether the run signs in first, and whether the launch imports Codebook's request-context preload (the product's launch and the harness's default do; without it the plain launch resolution runs).
 * @returns The run, not prepared yet.
 */
async function contextRun(
  t: TestContext,
  options: {
    mode: string
    request: NodeServerConfiguration['request']
    signIn?: boolean
    preload: boolean
  },
) {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-request-context-')),
  )
  let run: NodeServerRuntime | undefined
  // A failed test still ends the server it started, before its folder is removed.
  t.after(async () => {
    await run?.stop().catch(() => undefined)
    await removeTestFolder(workspace)
  })
  const port = await freeLoopbackPort()
  await copyFile(FIXTURE_SERVER, join(workspace, 'server.cjs'))
  await writeFile(
    join(workspace, 'fixture-server.json'),
    JSON.stringify({ mode: options.mode, port, host: '127.0.0.1' }),
  )
  const text = await readFile(join(workspace, 'server.cjs'), 'utf8')
  // The declared stop is the line of `explain` that every origin reaches, where `origin` names who reached it.
  const rows = text.split('\n')
  const index = rows.findIndex((row) => row.includes('explained`'))
  assert.ok(index >= 0)
  const configuration: NodeServerConfiguration = {
    version: 1,
    adapter: 'node-server',
    book: {
      bookId: 'fixture-api',
      revision: 1,
      nodeId: 'handler',
      anchorIndex: 0,
    },
    packageRoot: '.',
    entry: 'server.cjs',
    loader: 'node',
    port,
    request: options.request,
    ...(options.signIn ? { signIn: SIGN_IN } : {}),
    source: {
      path: 'server.cjs',
      hash: sha256(text),
      line: index + 1,
      column: (rows[index]?.indexOf('return') ?? 0) + 1,
    },
    inspections: [{ path: 'origin', mode: 'value', required: true }],
    additionalStops: undefined,
  }
  const real = realNodeServerDependencies(
    { executable: process.execPath, version: process.versions.node },
    20_000,
    new Map(),
  )
  run = createOwnedNodeServerRun({
    workspace,
    configuration,
    record: () => undefined,
    citedSources: [],
    runId: 'context-run',
    // The harness resolves the launch as the product does, with the preload; only the preload-absent case replaces it.
    dependencies: options.preload
      ? real
      : { ...real, resolveLaunch: resolveNodeServerLaunch },
  })
  return run
}

// Value: protects=AC 2a of Issue 388: a timer the sign-in handler started (from the listener that read its body) that reaches the declared line while the declared request is out is resumed and listed among the sign-in's stops, and the declared request's own stop that follows is the one captured; fails_when=the open window of the declared request decides (D7), so the timer's stop is captured with origin "sign-in timer" and explained as the request's, or the sign-in's context is lost in the body listener; why_new=D7 of Cycle 0153: no test covered it; seam=a real Node server with the product's preload, launcher, sender and run, the CDP stand-in for js-debug; no_claim=js-debug's DAP evaluate (the editor debugger's tests and the native check cover it)
test(
  'a timer the sign-in started that reaches the declared line while the declared request is out is resumed as a sign-in hit, not captured',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const run = await contextRun(t, {
      mode: 'sign-in-timer',
      request: { method: 'GET', path: '/profile' },
      signIn: true,
      preload: true,
    })
    await run.prepare()
    // Act
    await run.sendRequest('key-1', { secret: 'typed-words-of-the-learner' })
    const settled = await untilView(run, (view) =>
      SETTLED_STATES.has(view.state),
    )
    // Assert
    assert.equal(settled.state, 'paused')
    assert.deepEqual(settled.stopsHitDuringSignIn, [0])
    assert.equal(settled.captures.length, 1)
    assert.equal(settled.captures[0]?.facts['value:origin'], 'declared request')
    assert.equal(settled.captures[0]?.attribution, 'request')
  },
)

// Value: protects=AC 2b of Issue 388: an interval the server started at boot that reaches the declared line while the declared request is out is held and reported as outside the request, and nothing is captured; fails_when=the open window decides (D7), so the background work is captured with origin "boot interval" and explained as the request's; why_new=D7 of Cycle 0153: no test covered it; seam=a real Node server with the product's preload, launcher, sender and run, the CDP stand-in for js-debug; no_claim=js-debug's DAP evaluate
test(
  'an interval the server started at boot that reaches the declared line while the declared request is out is held as outside the request, not captured',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const run = await contextRun(t, {
      mode: 'boot-interval',
      request: { method: 'GET', path: '/profile' },
      preload: true,
    })
    await run.prepare()
    // Act
    await run.sendRequest('key-1')
    const settled = await untilView(run, (view) =>
      SETTLED_STATES.has(view.state),
    )
    // Assert
    assert.equal(settled.state, 'unattributed')
    assert.equal(settled.heldPause?.kind, 'unattributed')
    assert.deepEqual(settled.captures, [])
    assert.deepEqual(settled.stopsReached, [])
  },
)

// Value: protects=AC 2c of Issue 388: the declared request's own stop, reached from the listener that reads its POST body, is captured with attribution request and the response follows the continue; fails_when=the capture reads attribution timing (the request's own context is not read or not kept in the body's listeners), or the stop is held as outside the request; why_new=D7 of Cycle 0153; seam=a real Node server with the product's preload, launcher, sender and run, the CDP stand-in for js-debug; no_claim=js-debug's DAP evaluate
test(
  'the declared request own stop is captured with attribution request',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const run = await contextRun(t, {
      mode: 'declared-body',
      request: {
        method: 'POST',
        path: '/profile',
        contentType: 'application/json',
        body: '{"origin":"declared request"}',
      },
      preload: true,
    })
    await run.prepare()
    // Act
    await run.sendRequest('key-1')
    const settled = await untilView(run, (view) =>
      SETTLED_STATES.has(view.state),
    )
    assert.ok(settled.pause)
    await run.continue(settled.pause)
    const answered = await untilView(run, (view) => view.state === 'responded')
    // Assert
    assert.equal(settled.state, 'paused')
    assert.equal(settled.captures[0]?.facts['value:origin'], 'declared request')
    assert.equal(settled.captures[0]?.attribution, 'request')
    assert.equal(
      answered.response?.body,
      '{"answer":"declared request explained"}',
    )
  },
)

// Value: protects=AC 2d of Issue 388: without the preload the request window decides, as in v0.2.150.0: the declared request's stop is captured with attribution timing; fails_when=a server process without Codebook's request context loses its captures or reads attribution request; why_new=Issue 388 task 1 (the no-store row of O1); seam=a real Node server launched without the preload (the plain launch resolution), the CDP stand-in for js-debug; no_claim=js-debug's DAP evaluate
test(
  'without the preload the request window decides and the declared request stop is captured with attribution timing',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const run = await contextRun(t, {
      mode: 'declared-only',
      request: { method: 'GET', path: '/profile' },
      preload: false,
    })
    await run.prepare()
    // Act
    await run.sendRequest('key-1')
    const settled = await untilView(run, (view) =>
      SETTLED_STATES.has(view.state),
    )
    // Assert
    assert.equal(settled.state, 'paused')
    assert.equal(settled.captures[0]?.facts['value:origin'], 'declared request')
    assert.equal(settled.captures[0]?.attribution, 'timing')
  },
)
