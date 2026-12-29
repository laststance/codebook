import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { test } from 'node:test'

import { listenOnLoopback } from '../ownDebugServer'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { assessLaravelVite } from '../utils/assessLaravelVite'
import { rootVitePackage } from '../utils/resolveVitePackage'

import { createViteRepository } from './utils/createViteRepository'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import {
  learnersServer,
  refusalOf,
  startVite,
} from './utils/laravelViteHarness'

// Value: protects=the page finds its modules at the run's Vite and its links at the run's PHP, and the project has no trace of either afterwards; fails_when=the launcher starts with CI, which the plugin refuses, the plugin's placeholder is refused as a foreign origin, or public/hot stays; no_claim=the real plugin, which a check by hand runs
test('the project’s Vite starts for a page that PHP serves at another address, and leaves no hot file', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  const run = await startVite(context, {
    behavior: { port, logEnv: ['APP_URL', 'CI', 'HUSKY'] },
  })

  // Act
  const started = await run.started
  const hot = run.hot()
  const modules = await fetch(`http://127.0.0.1:${port}/`)
  const pagePort = Number(new URL(started.page?.origin ?? '').port)
  const output = run.app().outputTail()
  await run.app().close()

  // Assert
  assert.equal(started.port, port)
  assert.equal(started.page?.origin, `http://localhost:${pagePort}`)
  assert.notEqual(pagePort, port)
  assert.equal(hot, `http://127.0.0.1:${port}`)
  assert.equal(modules.status, 200)
  assert.match(output, new RegExp(`ENV APP_URL=http://localhost:${pagePort}\n`))
  assert.match(output, /ENV CI=\n/)
  assert.match(output, /ENV HUSKY=0\n/)
  assert.equal(run.hot(), undefined)
})

// Value: protects=a site that Laravel Herd or Valet secured, or whose config names another host for the websocket as Laravel's documentation does for Sail, can be learned from; fails_when=Vite serves over https with a certificate for another name, or public/hot names a host that the run does not seal; no_claim=a listener of its own for the websocket, which stays refused
test('a secured site is served over http at the address of the run', async (context) => {
  // Arrange
  const port = await freeLoopbackPort()
  const run = await startVite(context, {
    behavior: { port, laravelPlugin: { securedHost: 'shop.test' } },
  })
  const own = await startVite(context, {
    behavior: {
      port: await freeLoopbackPort(),
      server: { hmr: { port: 24_999 } },
    },
  })

  // Act
  await run.started
  const refusal = await refusalOf(own.started)

  // Assert
  assert.equal(run.hot(), `http://127.0.0.1:${port}`)
  assert.match(
    refusal,
    /^VITE_UNSUPPORTED .*server\.hmr is set \(its own port, host or server\)/,
  )
})

// Value: protects=the learner's application keeps finding the dev server that runs, whatever becomes of the run; fails_when=a run that is refused lets the plugin remove the file of a server that was started before or meanwhile; no_claim=none
test('a run that is refused leaves the hot file of the learner’s server where it was', async (context) => {
  // Arrange
  const learners = await learnersServer(context)
  const before = await startVite(context, {
    behavior: { port: await freeLoopbackPort() },
    files: { 'public/hot': learners },
  })
  const taken = createServer()
  context.after(() => taken.close())
  const busy = await startVite(context, {
    behavior: { port: await listenOnLoopback(taken) },
    beforePortCheck: (hotPath) => writeFileSync(hotPath, learners),
  })

  // Act
  const beforeRefusal = await refusalOf(before.started)
  const busyRefusal = await refusalOf(busy.started)
  await busy.app().close()

  // Assert
  assert.match(beforeRefusal, /^LARAVEL_REFUSED dev-server-running: /)
  assert.equal(before.app(), undefined)
  assert.equal(before.hot(), learners)
  assert.match(busyRefusal, /^VITE_PORT_UNAVAILABLE /)
  assert.equal(busy.hot(), learners)
})

// Value: protects=the learner can start their own dev server during a run, and their application finds it afterwards however the run's Vite ends; fails_when=the plugin's removal at the end takes their file, also when Vite ends without being asked, or an address of the run is put back; no_claim=a server that is started in the very moment of the end
test('a dev server that the learner starts during the run keeps its hot file', async (context) => {
  // Arrange
  const end = async (how: 'closed' | 'by itself') => {
    const run = await startVite(context, {
      behavior: { port: await freeLoopbackPort() },
    })
    await run.started
    writeFileSync(run.hotPath, 'http://127.0.0.1:5999')
    // Act
    if (how === 'by itself') {
      process.kill(run.app().pid!, 'SIGTERM')
      await waitUntil(() => !run.app().isRunning(), 'Vite to end', 10_000)
    }
    await run.app().close()
    return run.hot()
  }

  // Assert
  assert.equal(await end('closed'), 'http://127.0.0.1:5999')
  assert.equal(await end('by itself'), 'http://127.0.0.1:5999')
})

// Value: protects=a Vite that was killed leaves no address that keeps the application's page without styles; fails_when=only the plugin removes the file, which a killed process cannot; no_claim=an editor that is killed together with its Vite
test('a Vite that had to be killed leaves no hot file either', async (context) => {
  // Arrange
  const run = await startVite(context, {
    behavior: { port: await freeLoopbackPort() },
  })
  await run.started
  process.kill(run.app().pid!, 'SIGKILL')

  // Act
  await run.app().close()

  // Assert
  assert.equal(run.hot(), undefined)
})

// Value: protects=the learner knows why the page would have no modules; fails_when=a project whose plugin writes another file starts and shows a page without styles and scripts; no_claim=none
test('a project whose plugin writes another hot file is told so', async (context) => {
  // Arrange
  const run = await startVite(context, {
    behavior: {
      port: await freeLoopbackPort(),
      laravelPlugin: { hotFile: 'storage-hot' },
    },
  })

  // Act
  const refusal = await refusalOf(run.started)

  // Assert
  assert.match(refusal, /^LARAVEL_SERVER_FAILED hot-file: Vite started, but /)
})

// Value: protects=the source of the page is readable, and the passwords beside it are not; fails_when=every setting of the application is masked, so that `database` is blanked in the learner's code, or a password in Vite's output is not; no_claim=PHP's own output
test('of the application’s settings only what can be a secret is hidden in what Vite writes', async (context) => {
  // Arrange
  const password = ['hunter2', 'of', 'the', 'shop'].join('-')
  const run = await startVite(context, {
    behavior: {
      port: await freeLoopbackPort(),
      logLines: [`Order keeps its database behind ${password}`],
    },
    files: {
      '.env': `APP_NAME=Order\nSESSION_DRIVER=database\nDB_PASSWORD=${password}\n`,
    },
  })

  // Act
  const { maskModuleText } = await run.started

  // Assert
  assert.match(
    run.app().outputTail(),
    /Order keeps its database behind \[masked\]/,
  )
  assert.equal(
    maskModuleText?.(`const driver = 'database' // ${password}`),
    "const driver = 'database' // [masked]",
  )
})

// Value: protects=whoever needs the project's Vite is told in one sentence what is missing; fails_when=the learner reads of an adapter they did not choose, or an application whose pages need no Vite is refused for it; no_claim=each gap of Vite, which viteWorkspace.test.ts has
test('an application whose Vite cannot be started says so with Vite’s own gap', async (context) => {
  // Arrange
  const repository = await createViteRepository(context, {
    dev: 'webpack serve',
  })
  const other = await createViteRepository(context, { viteVersion: '3.2.0' })
  const check = (workspace: string) =>
    assessLaravelVite(rootVitePackage(workspace), {
      node: process.execPath,
      signal: context.signal,
    })

  // Act
  const noDevScript = await check(repository.root)
  const oldVite = await check(other.root)

  // Assert
  assert.ok('gap' in noDevScript)
  assert.match(
    noDevScript.gap,
    /^The dev script is outside what Codebook starts/,
  )
  assert.deepEqual(oldVite, {
    gap: 'Vite 3.2.0 is installed; Codebook supports Vite 4 to 8: the source maps of Vite 3 and older name a file in a form that Codebook cannot tie to the module the page loaded; a newer major than these has not been tried with Codebook.',
  })
})
