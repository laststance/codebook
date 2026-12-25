import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

import type {
  DevelopmentApp,
  DevelopmentServerStart,
} from '../developmentServerAdapter'
import type { DevServerDeclaration } from '../devServerDeclarationSchema'
import { DEV_SERVER_EXAMPLES } from '../devServerHelp'
import { StudyError } from '../errors'
import { REACT_SCRIPTS_DEV_ADAPTER } from '../reactScriptsDevAdapter'
import { REACT_SCRIPTS_NESTED_CONFIGURATION } from '../reactScriptsHelp'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { startRepositoryConfigSchema } from '../schemas'
import { parseReactScriptsStartScript } from '../utils/parseReactScriptsStartScript'
import { parseViteDevScript } from '../utils/parseViteDevScript'
import { declaredReactScriptsPort } from '../utils/reactScriptsChildEnvironment'
import { readRepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'
import { VITE_DEV_ADAPTER } from '../viteDevAdapter'
import { VITE_NESTED_CONFIGURATION } from '../viteHelp'

import {
  createViteRepository,
  freePort,
  type StubViteBehavior,
} from './utils/createViteRepository'
import {
  createReactScriptsRepository,
  reactScriptsStartRequest,
} from './utils/reactScriptsFixture'

/**
 * Starts the Vite adapter on a staged stub project and collects what the start reports; the server is closed when the test ends.
 * @param context - The test.
 * @param options - The `dev` script, the stub's behavior and the run's `devServer` declaration.
 * @returns The start's outcome (the server, or the error it ended with) and the notes it reported.
 * @example await startVite(context, { dev: 'node prepare.mjs && vite', behavior: { port } })
 */
async function startVite(
  context: TestContext,
  options: {
    dev: string
    behavior: StubViteBehavior
    devServer?: DevServerDeclaration
  },
) {
  const repository = await createViteRepository(context, { dev: options.dev })
  await repository.behave(options.behavior)
  const notes: string[] = []
  let app: DevelopmentApp | undefined
  context.after(async () => {
    await app?.close()
  })
  const request: DevelopmentServerStart = {
    workspace: repository.root,
    node: process.execPath,
    ...(options.devServer ? { devServer: options.devServer } : {}),
    record: () => undefined,
    inspectServer: false,
    signal: new AbortController().signal,
    alive: () => undefined,
    assertPortFree: async () => undefined,
    onDeclaredPort: () => undefined,
    onStartNotes: (value) => notes.push(...value),
    onApp: (value) => {
      app = value
    },
    onStep: () => undefined,
  }
  const outcome = await VITE_DEV_ADAPTER.start(request).catch(
    (error: unknown) => {
      assert.ok(error instanceof StudyError, String(error))
      return error
    },
  )
  return { outcome, notes, output: () => app?.outputTail() ?? '' }
}

/** Reads the message of a start that must have been refused. */
function messageOf(outcome: object): string {
  assert.ok(outcome instanceof StudyError, 'the start must be refused')
  return outcome.message
}

/** The issues of a version 3 configuration with a `devServer` declaration, as `path: message`; empty when it is accepted. */
function issuesOf(
  base: typeof VITE_NESTED_CONFIGURATION | object,
  devServer: unknown,
): string[] {
  const parsed = liveRepositoryConfigSchema.safeParse({ ...base, devServer })
  if (parsed.success) return []
  return parsed.error.issues.flatMap((issue) =>
    issue.code === 'invalid_union'
      ? issue.errors
          .flat()
          .filter((inner) => inner.path[0] === 'devServer')
          .map((inner) => `${inner.path.join('.')}: ${inner.message}`)
      : [`${issue.path.join('.')}: ${issue.message}`],
  )
}

/** The issues a new react-scripts start gets for a `devServer` declaration, as `path: message`; empty when it is accepted. */
function startIssuesOf(devServer: DevServerDeclaration): string[] {
  const parsed = startRepositoryConfigSchema.safeParse({
    ...REACT_SCRIPTS_NESTED_CONFIGURATION,
    devServer,
  })
  return parsed.success
    ? []
    : parsed.error.issues.map(
        (issue) => `${issue.path.join('.')}: ${issue.message}`,
      )
}

// Protects from: `node scripts/refresh-access-token.mjs && vp dev` (the dashboard of voidzero-dev/void) refused as "the operator &&".
test('a dev or start script that prepares something first starts from the statement after its last &&', () => {
  // Arrange
  const dashboard = 'node scripts/refresh-access-token.mjs && vp dev'

  // Act
  const vitePlus = parseViteDevScript(dashboard)
  const vite = parseViteDevScript(
    'pnpm build && node -e "a && b" && MODE=x vite --port 4000',
  )
  const reactScripts = parseReactScriptsStartScript(
    'node prepare.mjs && PORT=4000 react-scripts start',
  )

  // Assert
  assert.ok(vitePlus.accepted)
  assert.equal(vitePlus.script.skippedStatements, 1)
  assert.equal(vitePlus.script.viaVitePlus, true)
  assert.ok(vite.accepted)
  assert.equal(vite.script.port, 4000)
  // The quoted && joins no statements, so two stand before vite.
  assert.equal(vite.script.skippedStatements, 2)
  assert.deepEqual(vite.script.assignments, { MODE: 'x' })
  assert.deepEqual(reactScripts.readiness, {
    form: 'accepted',
    skippedStatements: 1,
  })
  assert.equal(reactScripts.assignments.PORT, '4000')
})

// Protects from: skipping a `cd` or an `export`, which would start the server in another folder or without its variables and say nothing.
test('a statement that changes what the server runs in is refused instead of skipped', () => {
  // Arrange
  const scripts: [string, string[]][] = [
    ['cd apps/web && vite', ['the shell command cd before &&']],
    ['export HTTPS=0 && vite', ['the shell command export before &&']],
    ['node api.mjs & sleep 1 && vite', ['the operator & before &&']],
    ['node a.mjs; node b.mjs && vite', ['the operator ; before &&']],
    ['&& vite', ['an empty statement before &&']],
    ['node generate.js;cd web && vite', ['the operator ; before &&']],
    ['node a.js&cd web && vite', ['the operator & before &&']],
    ['node a.js||cd web && vite', ['the operator || before &&']],
    ['node a.js|tee log && vite', ['the operator | before &&']],
    ['node a.js&&cd web&&vite', ['the shell command cd before &&']],
    ['"cd" web && vite', ['the shell command cd before &&']],
    ['c\\d web && vite', ['the shell command cd before &&']],
    ['> log cd web && vite', ['the shell command cd before &&']],
    [
      'command cd web && vite',
      ['a command before && that Codebook does not know as a program'],
    ],
    [
      '$RUN web && vite',
      ['a command before && that Codebook does not know as a program'],
    ],
    [
      'readonly HOME=/tmp&&vite',
      ['a command before && that Codebook does not know as a program'],
    ],
    [
      'read -r PATH <file&&vite',
      ['a command before && that Codebook does not know as a program'],
    ],
    // An assignment before the special command : stays set in sh.
    [
      'HOME=/tmp : && vite',
      ['a command before && that Codebook does not know as a program'],
    ],
    // Bash expands the braces to cd /tmp.
    [
      '{cd,/tmp} && vite',
      ['a command before && that Codebook does not know as a program'],
    ],
    ['node build > &&vite', ['a redirection without a file before &&']],
    // Each sets PORT in the shell itself, which an exported PORT hands to vite.
    [
      'echo "${PORT:=4000}" && vite',
      ['an expansion that can set a variable before &&'],
    ],
    [
      'echo ${PORT=4000} && vite',
      ['an expansion that can set a variable before &&'],
    ],
    [
      'echo ${HOST:-${PORT:=4000}} && vite',
      ['an expansion that can set a variable before &&'],
    ],
    [
      'echo $[PORT=4000] && vite',
      ['an expansion that can set a variable before &&'],
    ],
    ['MODE=x && vite', ['an assignment without a command before &&']],
    [
      '(cd web && vite',
      ['a group, a command substitution or an open quote before &&'],
    ],
    [
      'echo "$(cd web)" && vite',
      ['a group, a command substitution or an open quote before &&'],
    ],
  ]

  for (const [script, refused] of scripts) {
    // Act
    const reading = parseViteDevScript(script)
    // Assert
    assert.deepEqual(reading, { accepted: false, refused }, script)
  }
})

// Protects from: a quoted or commented && splitting a script in its middle, so Codebook would start a server the script only mentions.
test('a && inside quotes, behind an escape or in a comment never makes its tail the start of the server', () => {
  // Arrange
  const scripts = [
    'sh -c "node prepare.mjs && vite"',
    "sh -c 'node prepare.mjs && vite'",
    'echo \\&& vite',
    'node api.mjs # && vite',
  ]

  for (const script of scripts) {
    // Act
    const reading = parseViteDevScript(script)
    // Assert
    assert.equal(reading.accepted, false, script)
  }
})

// Protects from: harmless preparation refused, because it writes its output to a file, holds ; and & only as text or is a program of the project.
test('programs and harmless shell commands before && are skipped, with their redirections and quoted operators', () => {
  // Arrange
  const scripts = [
    'node a.mjs > out.log 2>&1 && vite',
    'node -e "a; b & c | d" && vite',
    "node -e 'a; b & c | d'&&vite",
    // These only read a variable, or hold the expansion as text.
    'echo "$PORT ${PORT} ${PORT:-4000}" && vite',
    "echo '${PORT:=4000}' && vite",
    'echo "\\${PORT:=4000}" && vite',
    './scripts/prepare.sh && vite',
    'svelte-kit sync && vite',
    'test -d dist && vite',
    // The value holds a non-breaking space, which is no blank for the shell.
    'node build && NAME=a\u00a0b vite',
    'node build --name=a\u00a0b && vite',
  ]

  for (const script of scripts) {
    // Act
    const reading = parseViteDevScript(script)
    // Assert
    assert.ok(reading.accepted, script)
    assert.equal(reading.script.skippedStatements, 1, script)
  }
})

// Protects from: a declared port that is none falling back to 3000 without a word, and a fallback that names the declaration as its source.
test('a declared PORT that react-scripts cannot use is refused, and only a usable one is named as the source', () => {
  // Arrange
  const unusable = ['abc', '65536', '0', '', ' 4000', '4e3']

  // Act
  const issues = unusable.map((PORT) => startIssuesOf({ env: { PORT } }))
  const otherCase = startIssuesOf({ env: { Port: '4000' } })
  const usable = startIssuesOf({ env: { PORT: '65535' } })
  const declared = declaredReactScriptsPort(
    { PORT: '4000' },
    { env: { PORT: '4000' } },
  )
  const fallback = declaredReactScriptsPort(
    { PORT: 'abc' },
    { env: { PORT: 'abc' } },
  )

  // Assert
  for (const found of issues)
    assert.deepEqual(found, [
      'devServer.env.PORT: expected a port: a whole number from 1 to 65535.',
    ])
  assert.deepEqual(otherCase, [
    'devServer.env.Port: expected the port as PORT, in capitals, the only spelling react-scripts reads.',
  ])
  assert.deepEqual(usable, [])
  assert.deepEqual(declared, { port: 4000, source: 'devServer.env PORT' })
  assert.deepEqual(fallback, {
    port: 3000,
    source: "react-scripts' default port",
  })
})

// Protects from: a start that leaves out the project's preparation without a word to the learner, in the run and in codebook_status.
test('a run of a script with preparation starts the server and says what it skipped', async (context) => {
  // Arrange
  const port = await freePort()
  const skipped =
    'Codebook starts Vite itself and skips 1 statement(s) before the last && of package.json scripts.dev. Whether that preparation is done has not been checked.'
  const repository = await createViteRepository(context, {
    dev: 'node prepare.mjs && vite',
  })

  // Act
  const run = await startVite(context, {
    dev: 'node prepare.mjs && vite',
    behavior: { port },
  })
  const status = await readRepositoryAdapterReadiness(
    repository.root,
    process.execPath,
    new AbortController().signal,
  )

  // Assert
  assert.ok(!(run.outcome instanceof StudyError))
  assert.equal(run.outcome.port, port)
  assert.deepEqual(run.notes, [skipped])
  assert.equal(status['vite-dev'].ready, true)
  assert.deepEqual(status['vite-dev'].devScript, {
    form: 'accepted',
    skippedStatements: 1,
  })
  assert.deepEqual(status['vite-dev'].notes, [skipped])
})

// Protects from: the board, canvas, chat and server-dbmon examples of solidjs/solid, whose config turns HTTPS on unless HTTPS=0, which no declaration could say.
test('a config that a variable switches to plain HTTP starts with the variable declared, and its refusal names the way', async (context) => {
  // Arrange
  const port = await freePort()
  const behavior = { port, httpsUnless: 'HTTPS', logEnv: ['HTTPS'] }

  // Act
  const refused = await startVite(context, { dev: 'vite', behavior })
  const started = await startVite(context, {
    dev: 'HTTPS=1 vite',
    behavior,
    devServer: { env: { HTTPS: '0' } },
  })

  // Assert
  assert.match(
    messageOf(refused.outcome),
    /server\.https is set\..*declare it in devServer\.env\.$/,
  )
  assert.ok(!(started.outcome instanceof StudyError))
  assert.equal(started.outcome.port, port)
  assert.match(started.output(), /ENV HTTPS=0/)
  assert.deepEqual(started.notes, [
    'The server runs with these declared environment variables: HTTPS.',
  ])
})

// Protects from: the Lit examples of TanStack/query, whose dev script is a file that spawns vite, staying out of reach.
test('a wrapping dev script starts with the command its declaration names, and only then', async (context) => {
  // Arrange
  const port = await freePort()
  const dev = 'node ./scripts/dev.mjs'
  const behavior = { port, logEnv: ['VITE_API_PORT'] }

  // Act
  const refused = await startVite(context, { dev, behavior })
  const started = await startVite(context, {
    dev,
    behavior,
    devServer: { command: 'vite', env: { VITE_API_PORT: '4184' } },
  })
  const needless = await startVite(context, {
    dev: 'vite',
    behavior,
    devServer: { command: 'vite' },
  })

  // Assert
  assert.match(
    messageOf(refused.outcome),
    /the command word node\..*declare the one command in it that starts Vite as devServer\.command/,
  )
  assert.ok(!(started.outcome instanceof StudyError))
  assert.match(started.output(), /ENV VITE_API_PORT=4184/)
  assert.deepEqual(started.notes, [
    'Codebook did not run package.json scripts.dev: it starts the declared command `vite`, and nothing else that script starts is running.',
    'The server runs with these declared environment variables: VITE_API_PORT.',
  ])
  assert.match(messageOf(needless.outcome), /Leave command out/)
})

// Protects from: the graphql-codegen example of reduxjs/redux-toolkit, whose start script is `concurrently --restart-tries 20 'npm:watch-*'`.
test('a react-scripts app behind concurrently starts with the declared command and port', async (context) => {
  // Arrange
  const repository = await createReactScriptsRepository(context, {
    startScript: () => "concurrently --restart-tries 20 'npm:watch-*'",
  })
  const { request, declared, handle } = await reactScriptsStartRequest(
    repository,
    new AbortController().signal,
  )
  context.after(async () => {
    await handle.app?.close()
  })
  const notes: string[] = []
  request.onStartNotes = (value) => notes.push(...value)

  // Act
  const refused = await REACT_SCRIPTS_DEV_ADAPTER.start(request).then(
    () => assert.fail('the start must be refused'),
    (error: unknown) => error,
  )
  const started = await REACT_SCRIPTS_DEV_ADAPTER.start({
    ...request,
    devServer: {
      command: 'react-scripts start',
      env: { PORT: String(repository.port) },
    },
  })
  const environment = JSON.parse(await readFile(repository.envFile, 'utf8'))

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.details?.reason, 'start-script-not-react-scripts')
  assert.match(
    refused.recoveryOverride ?? '',
    /devServer\.command "react-scripts start"/,
  )
  assert.equal(started.port, repository.port)
  assert.equal(environment.PORT, String(repository.port))
  assert.deepEqual(declared, [
    { port: repository.port, source: 'devServer.env PORT' },
  ])
  assert.deepEqual(notes, [
    'Codebook did not run package.json scripts.start: it starts the declared command `react-scripts start`, and nothing else that script starts is running.',
    'The server runs with these declared environment variables: PORT.',
  ])
})

// Protects from: a devServer.command that replaces a start script Codebook can follow, so the run would not be the project's own start.
test('a declared command beside a plain react-scripts start is refused', async (context) => {
  // Arrange
  const repository = await createReactScriptsRepository(context)
  const { request } = await reactScriptsStartRequest(
    repository,
    new AbortController().signal,
  )

  // Act
  const refused = await REACT_SCRIPTS_DEV_ADAPTER.start({
    ...request,
    devServer: { command: 'react-scripts start' },
  }).then(
    () => assert.fail('the start must be refused'),
    (error: unknown) => error,
  )

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.details?.reason, 'start-command-not-needed')
})

// Protects from: a help example the schema refuses, and a devServer accepted by an adapter that would ignore it.
test('the declarations the help shows are accepted by vite-dev and react-scripts-dev and by no other adapter', () => {
  // Arrange
  const nextConfiguration = {
    ...VITE_NESTED_CONFIGURATION,
    adapter: 'next-dev-webpack',
  }

  // Act / Assert
  assert.deepEqual(
    issuesOf(VITE_NESTED_CONFIGURATION, DEV_SERVER_EXAMPLES.variable),
    [],
  )
  assert.deepEqual(
    issuesOf(VITE_NESTED_CONFIGURATION, DEV_SERVER_EXAMPLES.wrappedVite),
    [],
  )
  assert.deepEqual(
    issuesOf(
      REACT_SCRIPTS_NESTED_CONFIGURATION,
      DEV_SERVER_EXAMPLES.wrappedReactScripts,
    ),
    [],
  )
  assert.equal(
    liveRepositoryConfigSchema.safeParse({
      ...nextConfiguration,
      devServer: DEV_SERVER_EXAMPLES.variable,
    }).success,
    false,
  )
})

// Protects from: a secret in a configuration that is saved with the replay, a variable that loads code, and a command that is a shell line.
test('devServer refuses secrets, variables Codebook or Node owns and commands outside the start grammar', () => {
  // Arrange
  const refusals: [unknown, RegExp][] = [
    [{ env: { API_TOKEN: 'x' } }, /API_TOKEN: expected no secret/],
    [
      { env: { FLAGS: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789' } },
      /FLAGS: expected no secret/,
    ],
    [{ env: { NODE_OPTIONS: '--import ./x.mjs' } }, /can load code/],
    [{ env: { ESBUILD_BINARY_PATH: 'x' } }, /can load code/],
    [{ env: { host: '0.0.0.0' } }, /Codebook sets host for the run/],
    [{ env: { 'A-B': '1' } }, /expected a variable name/],
    [{ env: {} }, /expected 1 to 16 variables/],
    [{}, /expected command, env or both/],
    [{ command: 'vite && node api.mjs' }, /expected the one command/],
    [{ command: 'node prepare.mjs && vite' }, /it holds the operator &&/],
    [{ command: 'HTTPS=0 vite' }, /declare it in devServer\.env/],
    [{ command: 'react-scripts start' }, /such as "vite" or "vp dev"/],
  ]

  for (const [devServer, expected] of refusals) {
    // Act
    const issues = issuesOf(VITE_NESTED_CONFIGURATION, devServer)
    // Assert
    assert.ok(
      issues.some((issue) => expected.test(issue)),
      `${JSON.stringify(devServer)}: ${issues.join(' | ')}`,
    )
  }
  assert.deepEqual(
    issuesOf(VITE_NESTED_CONFIGURATION, { env: { NODE_ENV: 'production' } }),
    [],
  )
})
