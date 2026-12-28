import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'

import { createLaravelRunParts } from '../createLaravelRunParts'
import { DebuggedLaravelServer } from '../debuggedLaravelServer'
import { StudyError } from '../errors'
import { listenOnLoopback } from '../ownDebugServer'
import { PlainLaravelServer } from '../plainLaravelServer'
import {
  type LaravelConfiguration,
  operationsRepositoryConfigSchema,
} from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { LaravelRunQuestion } from '../utils/createLaravelRunAsker'

import { folderWith } from './utils/folderWith'
import {
  APP_KEY_LINE,
  BUILT_FILES,
  CART_SOURCE,
  CONTROLLER_STOP,
  LARAVEL_PROJECT,
  laravelDeclaration,
} from './utils/laravelProject'
import { standInPhp } from './utils/standInPhp'

/** The Laravel side of one run over a small application, with a PHP that answers from files and a learner who agrees. */
async function partsOf(
  context: TestContext,
  options: {
    configuration?: LaravelConfiguration
    files?: Record<string, string>
    /** Runs while the learner reads the question. */
    whileAsked?: (at: (path: string) => string) => void
  } = {},
) {
  const project = await folderWith({ ...LARAVEL_PROJECT, ...options.files })
  context.after(() => project.dispose())
  const php = await standInPhp()
  context.after(() => php.dispose())
  const questions: LaravelRunQuestion[] = []
  const unused = (): never => assert.fail('nothing is started here')
  const parts = createLaravelRunParts({
    privateRoots: { storage: [], home: php.folder },
    confirmRun: async (question) => {
      questions.push(question)
      options.whileAsked?.(project.at)
      return true
    },
    runClock: { now: () => 0, set: () => () => undefined },
    readCodeLines: async (_compiler, { lines }) => ({ codeLines: [...lines] }),
    debuggerParts: {
      debugger: { launch: unused, continuePause: unused, stop: unused },
      createDebugger: unused,
      createReader: unused,
      readStop: unused,
    },
    inherited: { PATH: php.path, HOME: php.folder },
  })
  const { signal } = context
  const plan = async () =>
    parts.plan({
      workspace: project.folder,
      node: process.execPath,
      package: await parts.resolvePackage(project.folder, '.'),
      configuration:
        options.configuration ?? laravelDeclaration([CONTROLLER_STOP]),
      descriptor: { sources: [] } as unknown as Parameters<
        typeof parts.plan
      >[0]['descriptor'],
      signal,
    })
  return { parts, plan, questions, project, php, signal }
}

/** What a run hands to the server of a page beside its plan. */
const SERVER = {
  runId: 'run-1',
  origin: 'http://localhost:52011',
  vite: {} as Parameters<
    ReturnType<typeof createLaravelRunParts>['createServer']
  >[0]['vite'],
  events: {
    isOfPage: () => false,
    judgeHit: async () =>
      ({ action: 'pass', reason: 'unknown-request' }) as const,
    onHitDropped: () => undefined,
    onSecrets: () => undefined,
    onPause: () => undefined,
    onOutput: () => undefined,
    onForeignMove: () => undefined,
  },
}

// Value: protects=one object carries a run from the plan to its server: the question names what the plan found, and PHP is under the debugger only when a stop lies in it; fails_when=the question shows a private folder, or a run with page stops only starts a debug session; no_claim=the servers themselves
test('a run plans, asks and gets the server its stops need', async (context) => {
  // Arrange
  const withStop = await partsOf(context, {
    configuration: laravelDeclaration([CONTROLLER_STOP], {
      phpServer: { env: { QUEUE_CONNECTION: 'sync' } },
    }),
  })
  const pageOnly = await partsOf(context, {
    configuration: laravelDeclaration([]),
  })

  // Act
  const plan = await withStop.plan()
  await withStop.parts.confirm(plan, { id: 'run-1', signal: withStop.signal })
  const debugged = withStop.parts.createServer({ ...SERVER, plan })
  const plain = pageOnly.parts.createServer({
    ...SERVER,
    plan: await pageOnly.plan(),
  })

  // Assert
  const [question] = withStop.questions
  assert.equal(question?.phpPath, '~/bin/php')
  assert.deepEqual(question?.debugger, { xdebugVersion: '3.5.3', stops: 1 })
  assert.deepEqual(question?.environment, { QUEUE_CONNECTION: 'sync' })
  assert.ok(debugged instanceof DebuggedLaravelServer)
  assert.ok(plain instanceof PlainLaravelServer)
  assert.equal(plain.origin, 'http://localhost:52011')
})

// Value: protects=a password that came into the project while the learner read the question is hidden, and so is what they typed into the page; fails_when=the mask knows only what the first look saw, or a refusal shows a private folder; no_claim=none
test('the mask of a run learns what came after the plan', async (context) => {
  // Arrange
  const late = ['correct', 'horse', 'battery'].join('-')
  const typed = ['my', 'own', 'pass', 'phrase'].join(' ')
  const run = await partsOf(context, {
    whileAsked: (at) =>
      writeFileSync(
        at('.env'),
        `APP_NAME=Order\nDB_PASSWORD=${late}\n${APP_KEY_LINE}`,
      ),
  })
  const plan = await run.plan()
  const before = run.parts.mask(`denied for ${late}`)

  // Act
  await run.parts.confirm(plan, { id: 'run-1', signal: run.signal })
  run.parts.hide(typed)

  // Assert
  assert.equal(before, `denied for ${late}`)
  assert.equal(
    run.parts.mask(`denied for ${late}, ${typed}`),
    'denied for [masked], [masked]',
  )
})

// Value: protects=the learner's own dev server, started while they read the question; fails_when=the start goes on from what the first look saw; no_claim=what else can have changed, which planLaravelRun.test.ts has
test('a run is refused after the answer when its application is not set up any more', async (context) => {
  // Arrange
  const run = await partsOf(context, {
    files: { 'bootstrap/cache/.gitignore': '*' },
    whileAsked: (at) =>
      writeFileSync(at('bootstrap/cache/config.php'), '<?php return [];\n'),
  })
  const plan = await run.plan()

  // Act
  const refusal = await run.parts
    .confirm(plan, { id: 'run-1', signal: run.signal })
    .catch((error: unknown) => error)

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'LARAVEL_REFUSED')
  assert.deepEqual(refusal.details, {
    reason: 'config-cached',
    sideEffects: 'none',
    packageRoot: '.',
  })
})

// Value: protects=the learner reads where the scripts of the page come from as it is when the run starts; fails_when=the run keeps the plan from before the question and says that built scripts run while Laravel takes those of a dev server started meanwhile; no_claim=a dev server that starts after the second look
test('a dev server that the learner starts while they are asked is named in the notes of the run', async (context) => {
  // Arrange
  const server = createServer((_request, response) => response.end())
  context.after(() => server.close())
  const address = `http://127.0.0.1:${await listenOnLoopback(server)}`
  const run = await partsOf(context, {
    configuration: laravelDeclaration([CONTROLLER_STOP], {
      source: {
        path: 'public/js/cart.js',
        hash: sha256(CART_SOURCE),
        line: 2,
        column: 1,
      },
    }),
    files: {
      ...BUILT_FILES,
      'public/js/cart.js': CART_SOURCE,
      // A `dev` script that only wraps Vite: Codebook does not start it.
      'package.json':
        '{"scripts":{"dev":"concurrently vite"},"devDependencies":{"laravel-vite-plugin":"^3.1","vite":"^8.0.0"}}',
    },
    whileAsked: (at) => writeFileSync(at('public/hot'), address),
  })
  const plan = await run.plan()

  // Act
  const held = await run.parts.confirm(plan, {
    id: 'run-1',
    signal: run.signal,
  })

  // Assert
  const sourceOf = (notes: readonly string[]) =>
    /so (.+?)\. In detail:/.exec(notes[0] ?? '')?.[1]
  assert.equal(
    sourceOf(plan.notes),
    'the page runs with the assets that were built last',
  )
  assert.equal(
    sourceOf(held.notes),
    `the page takes its scripts from the dev server that runs at ${address}`,
  )
  assert.deepEqual(held.hotFile, { kind: 'in-use', address })
})

// Value: protects=another adapter's run never reaches Laravel's checks; fails_when=its configuration is taken for one of an application; no_claim=none
test('the configuration of another adapter is no application', async (context) => {
  // Arrange
  const { parts, project, signal } = await partsOf(context)
  const { adapter: _laravel, ...rest } = laravelDeclaration([])
  const configuration = operationsRepositoryConfigSchema.parse({
    ...rest,
    adapter: 'vite-dev',
  })
  const resolved = await parts.resolvePackage(project.folder, '.')

  // Act and assert
  assert.throws(
    () =>
      parts.plan({
        workspace: project.folder,
        node: process.execPath,
        package: resolved,
        configuration,
        descriptor: { sources: [] } as unknown as Parameters<
          typeof parts.plan
        >[0]['descriptor'],
        signal,
      }),
    /A run of "vite-dev" has no Laravel side/,
  )
})
