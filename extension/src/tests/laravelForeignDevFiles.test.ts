import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { listenOnLoopback } from '../ownDebugServer'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { assessLaravelVite } from '../utils/assessLaravelVite'
import { rootVitePackage } from '../utils/resolveVitePackage'

import {
  createViteRepository,
  type StubViteBehavior,
} from './utils/createViteRepository'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import {
  learnersServer,
  refusalOf,
  startVite,
} from './utils/laravelViteHarness'

const HOT = 'public/hot'
const FONTS = 'public/fonts-manifest.dev.json'
/** What the learner's own dev server at port 5999 writes. */
const LEARNERS = {
  hot: 'http://127.0.0.1:5999',
  fonts: '{"style":"src: url(\\"http://127.0.0.1:5999/fonts/arial.woff2\\")"}',
}

/** A port that somebody else has for as long as the test runs. */
async function takenPort(context: TestContext): Promise<number> {
  const taken = createServer()
  context.after(() => taken.close())
  return listenOnLoopback(taken)
}

/** A config that calls laravel-vite-plugin with these options beside its input. */
const pluginCall = (options: string): string =>
  `import laravel from 'laravel-vite-plugin'\nexport default { plugins: [laravel({ input: 'resources/js/app.js', ${options} })] }\n`

/** What the check before a start says about a project with this config. */
async function configAnswer(
  context: TestContext,
  config: string,
  file = 'vite.config.ts',
): Promise<string> {
  const { root } = await createViteRepository(context)
  writeFileSync(`${root}/${file}`, config)
  const vite = await assessLaravelVite(rootVitePackage(root), {
    node: process.execPath,
    signal: context.signal,
  })
  return 'gap' in vite ? vite.gap : 'accepted'
}

/** Starts the Vite of a project with fonts and waits until both files are written. */
async function startWithFonts(
  context: TestContext,
  behavior: Partial<StubViteBehavior> = {},
) {
  const port = await freeLoopbackPort()
  const run = await startVite(context, {
    behavior: { port, laravelPlugin: { fonts: true }, ...behavior },
  })
  await run.started
  await waitUntil(
    () => run.textIn(FONTS)?.includes(`127.0.0.1:${port}/`),
    'the fonts of the run',
    10_000,
  )
  return run
}

// Value: protects=the learner's running dev server keeps its file when the project puts that somewhere else (`hotFile`, which Laravel's documentation shows), and hears why before anything starts; fails_when=a call of the plugin that says so in plain text passes; no_claim=an option whose value the text does not show, which the next tests have
test('a project that moves its hot file is refused before Vite starts, by the file and the option', async (context) => {
  // Arrange
  const refused = async (config: string, file?: string) =>
    configAnswer(context, config, file)

  // Act
  const answers = [
    await refused(pluginCall("hotFile: 'storage/vite.hot'")),
    await refused(pluginCall("publicDirectory: 'web'"), 'vite.config.js'),
    await refused(
      "import { default as vite, refreshPaths } from 'laravel-vite-plugin'\nexport default { plugins: lazy(() => [vite({ input: 'a.js', 'hotFile': 'hot' })]) }\n",
    ),
  ]

  // Assert
  assert.equal(
    answers[0],
    '`vite.config.ts` sets the option `hotFile` of laravel-vite-plugin, which moves the file by which Laravel finds Vite. Codebook watches `public/hot` alone: elsewhere, a run could delete the file of a dev server of yours.',
  )
  assert.match(
    answers[1]!,
    /^`vite\.config\.js` sets the option `publicDirectory` of laravel-vite-plugin/,
  )
  assert.match(answers[2]!, /sets the option `hotFile`/)
})

// Value: protects=an ordinary project starts, whatever its config calls its own names: only what the plugin is told counts, and what the text does not show is judged by where the plugin writes; fails_when=a constant, a comment, another plugin's option, a value that is the usual one or a text nobody can read refuses the project; no_claim=that such a project's plugin writes `public/hot`, which the next test has
test('a config that only looks as if it moved the hot file is not refused', async (context) => {
  // Arrange
  const configs = [
    pluginCall(
      "// hotFile: 'storage/vite.hot',\n hotFile: './public/hot', publicDirectory: 'web'",
    ),
    pluginCall("publicDirectory: '/public'"),
    `const publicDirectory = 'public'\n${pluginCall('refresh: true')}export const publicDir = publicDirectory\n`,
    `const hotFile = 'public/hot'\n${pluginCall('hotFile')}`,
    pluginCall('hotFile: process.env.HOT'),
    pluginCall("hotFile: 'storage/vite.hot', ...usual"),
    "import other from 'other-plugin'\nexport default { plugins: [other({ hotFile: 'storage/vite.hot' })] }\n",
    `${pluginCall("hotFile: 'storage/vite.hot'")} }}}`,
  ]

  // Act
  const answers = await Promise.all(
    configs.map((config) => configAnswer(context, config)),
  )

  // Assert
  assert.deepEqual(answers, Array(8).fill('accepted'))
})

// Value: protects=the files of the learner's running dev server where no text says that the project keeps them elsewhere: the first write shows it, and nothing is written over them or deleted, whether Vite listens or is refused before; fails_when=the plugin writes before anybody looks where, or its removal runs at the end; no_claim=the real plugin, which a check by hand runs
test('a plugin that keeps its files elsewhere without saying so writes and deletes nothing there', async (context) => {
  // Arrange
  const laravelPlugin = { hotFile: 'storage/vite.hot', fonts: true } as const
  const files = {
    'storage/vite.hot': LEARNERS.hot,
    'storage/fonts-manifest.dev.json': LEARNERS.fonts,
  }
  const listening = await startVite(context, {
    behavior: { port: await freeLoopbackPort(), laravelPlugin },
    files,
  })
  const refused = await startVite(context, {
    behavior: { port: await takenPort(context), laravelPlugin },
    files,
    beforePortCheck: () => undefined,
  })

  // Act
  const answers = [
    await refusalOf(listening.started),
    await refusalOf(refused.started),
  ]
  for (const run of [listening, refused]) await run.app().close()

  // Assert
  assert.match(
    answers[0]!,
    /^LARAVEL_SERVER_FAILED hot-file: Vite started, but `public\/hot` does not name its address/,
  )
  assert.match(answers[1]!, /^VITE_PORT_UNAVAILABLE /)
  for (const run of [listening, refused])
    assert.deepEqual(
      Object.keys(files).map((name) => run.textIn(name)),
      [LEARNERS.hot, LEARNERS.fonts],
    )
})

// Value: protects=another plugin of the project that writes the server's address into a file of its own does so in a run too; fails_when=the look at where laravel-vite-plugin writes swallows it, or ends the run; no_claim=none
test('a file of another plugin that names the address is written', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  const run = await startVite(context, {
    behavior: { port, writesAddressTo: 'address.txt' },
  })

  // Act
  await run.started

  // Assert
  assert.equal(run.textIn('address.txt'), `http://127.0.0.1:${port}`)
  assert.equal(run.hot(), `http://127.0.0.1:${port}`)
})

// Value: protects=the learner's own dev server when they change the project's Vite config or an `.env` file during a run: for that Vite puts a new server in place of the first, whose plugin writes over the file; fails_when=the run's Vite restarts, so the learner's file is lost, or the address of a port nobody has stays; no_claim=what the changed config says, which the next run reads
test('a change of the project’s config during the run restarts no Vite', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  const run = await startVite(context, {
    behavior: { port, restartPort: await freeLoopbackPort() },
  })
  await run.started
  writeFileSync(run.hotPath, LEARNERS.hot)
  const keepsSettings = (): boolean =>
    run.app().outputTail().includes('keeps the settings it started with')

  // Act
  await fetch(`http://127.0.0.1:${port}/config-changed`)
  await waitUntil(
    () => keepsSettings() || run.hot() !== LEARNERS.hot,
    'the answer to the change',
    10_000,
  )
  const during = run.hot()
  const modules = await fetch(`http://127.0.0.1:${port}/`)
  await run.app().close()

  // Assert
  assert.equal(during, LEARNERS.hot)
  assert.equal(modules.status, 200)
  assert.equal(run.hot(), LEARNERS.hot)
  assert.ok(keepsSettings())
})

// Value: protects=the learner's pages keep their fonts and their modules when their own dev server started during the run, or when the run is refused; fails_when=the plugin takes the fonts manifest of their server away as Vite closes or as its process ends; no_claim=the real plugin, which a check by hand runs
test('the fonts of the learner’s own dev server stay as its hot file does', async (context) => {
  // Arrange
  const end = async (how: 'closed' | 'by itself') => {
    const run = await startWithFonts(context)
    writeFileSync(run.at(HOT), LEARNERS.hot)
    writeFileSync(run.at(FONTS), LEARNERS.fonts)
    // Act
    if (how === 'by itself') {
      process.kill(run.app().pid!, 'SIGTERM')
      await waitUntil(() => !run.app().isRunning(), 'Vite to end', 10_000)
    }
    await run.app().close()
    return { hot: run.textIn(HOT), fonts: run.textIn(FONTS) }
  }
  const refused = await startVite(context, {
    behavior: {
      port: await takenPort(context),
      laravelPlugin: { fonts: true },
    },
    files: { [FONTS]: LEARNERS.fonts },
    beforePortCheck: () => undefined,
  })
  const refusal = await refusalOf(refused.started)
  await refused.app().close()

  // Assert
  assert.deepEqual(await end('closed'), LEARNERS)
  assert.deepEqual(await end('by itself'), LEARNERS)
  assert.match(refusal, /^VITE_PORT_UNAVAILABLE /)
  assert.equal(refused.textIn(FONTS), LEARNERS.fonts)
})

// Value: protects=the project has no trace of the run's fonts, which name an address that is gone; fails_when=they are taken for those of another server and written back, or a killed Vite leaves them; no_claim=an editor that is killed together with its Vite
test('the fonts of the run itself are gone with its Vite', async (context) => {
  // Arrange
  const closed = await startWithFonts(context)
  const killed = await startWithFonts(context)
  process.kill(killed.app().pid!, 'SIGKILL')

  // Act
  await closed.app().close()
  await killed.app().close()

  // Assert
  assert.deepEqual(
    [closed, killed].map((run) => [run.textIn(HOT), run.textIn(FONTS)]),
    [
      [undefined, undefined],
      [undefined, undefined],
    ],
  )
})

// Value: protects=the file of a dev server that the learner starts while Codebook still reads the project's config: it takes seconds, and the plugin overwrites the file as soon as Vite listens; fails_when=the file is looked at only before Vite starts, or the chat is told that nothing of the project ran although its config did; no_claim=none
test('a dev server that the learner starts while the config is read ends the start', async (context) => {
  // Arrange
  const learners = await learnersServer(context)
  const run = await startVite(context, {
    behavior: { port: await freeLoopbackPort() },
    beforePortCheck: (hotPath) => writeFileSync(hotPath, learners),
  })

  // Act
  const failure = await run.started.catch((error: unknown) => error)
  await run.app().close()

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'LARAVEL_SERVER_FAILED')
  // The project's config ran, so nobody may be told that nothing did.
  assert.deepEqual(failure.details, {
    reason: 'dev-server-running',
    sideEffects: 'unknown',
  })
  assert.equal(
    failure.message,
    `A Vite dev server started for this project at ${learners} (\`public/hot\`) while Codebook read its Vite config, and a second one would take that file away from it. The project's Vite config ran for it; PHP and the page did not start. Stop that server (Ctrl+C where \`composer dev\` or \`npm run dev\` runs), then start again.`,
  )
  assert.equal(run.hot(), learners)
})

// Value: protects=the file of a dev server that writes it between that look and Vite's start to listen, also when it writes the very address that a dead one had left there; fails_when=what stands there when the launcher hears of the listening counts as nobody's, so it is written over and deleted; no_claim=none
test('a dev server that writes its file right after the last look keeps it', async (context) => {
  // Arrange
  const stale = `http://127.0.0.1:${await freeLoopbackPort()}`
  const anew = await startVite(context, {
    behavior: { port: await freeLoopbackPort() },
    beforeListenCommand: (hotPath) => writeFileSync(hotPath, LEARNERS.hot),
  })
  const again = await startVite(context, {
    behavior: { port: await freeLoopbackPort() },
    files: { [HOT]: stale },
    beforeListenCommand: (hotPath) => writeFileSync(hotPath, stale),
  })

  // Act
  for (const run of [anew, again]) {
    await run.started
    await run.app().close()
  }

  // Assert
  assert.equal(anew.hot(), LEARNERS.hot)
  assert.equal(again.hot(), stale)
})

// Value: protects=the same file in the last moment, after that look and before Vite listens: the run overwrites it and gives it back; fails_when=the learner's server is lost to their application, an address that a dead server had left comes back, or one of a server that ended meanwhile does; no_claim=a server that writes in the very moment in which Vite's process ends
test('what the run overwrote in the moment Vite listens stands there again at the end', async (context) => {
  // Arrange
  const theirs = await startWithFonts(context, {
    appearsBeforeListen: { [HOT]: LEARNERS.hot, [FONTS]: LEARNERS.fonts },
  })
  const ended = await startWithFonts(context, {
    appearsBeforeListen: { [HOT]: LEARNERS.hot, [FONTS]: LEARNERS.fonts },
  })
  const left = await startVite(context, {
    behavior: { port: await freeLoopbackPort() },
    files: { [HOT]: `http://127.0.0.1:${await freeLoopbackPort()}` },
  })
  await left.started
  const during = theirs.textIn(HOT)

  // Act
  // The learner's server ends first: its plugin deletes the files, whoever wrote them.
  rmSync(ended.at(HOT))
  rmSync(ended.at(FONTS))
  for (const run of [theirs, ended, left]) await run.app().close()

  // Assert
  assert.notEqual(during, LEARNERS.hot)
  assert.equal(theirs.textIn(HOT), LEARNERS.hot)
  assert.equal(theirs.textIn(FONTS), LEARNERS.fonts)
  assert.equal(ended.textIn(HOT), undefined)
  assert.equal(ended.textIn(FONTS), undefined)
  assert.equal(left.hot(), undefined)
})
