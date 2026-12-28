import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'

import { PhpRunFolder } from '../phpRunFolder'
import { phpRunOwnerSchema } from '../phpRunOwnerSchema'
import type { PhpInstallation } from '../utils/readPhpInstallation'
import { readProcessStart } from '../utils/readProcessStart'

import { busyProcessStart, hangingProcessStart } from './utils/busyProcessStart'
import { idleChild } from './utils/idleChild'

const INSTALLATION: PhpInstallation = {
  php: '/opt/homebrew/bin/php',
  binary: {
    path: '/opt/homebrew/Cellar/php/8.5.13/bin/php',
    identity: undefined,
  },
  version: '8.5.13',
  xdebug: { file: '/opt/php/xdebug.so', isLoaded: false, version: '3.5.3' },
  scanPath: '/Users/ada/Library/Application Support/Herd/config/php/85',
  reportsDeprecations: true,
  readingSettings: {},
}

// Value: protects=PHP reads the learner's settings first and Codebook's last, so the memory limit stays and neither a debugger mode nor a preloaded file of the learner's wins; fails_when=the learner's folder is left out, as Laravel Herd's was, or stands behind; no_claim=what PHP does with them, which a real run shows
test('PHP reads the learner’s settings first, then those that make it connect to Codebook', async (context) => {
  // Arrange
  const folder = await PhpRunFolder.create(INSTALLATION)
  context.after(() => folder.remove())

  // Act
  const scanPath = await folder.writeSettings(52_011)
  const settings = readFileSync(join(folder.path, 'codebook.ini'), 'utf8')

  // Assert
  assert.equal(
    scanPath,
    `/Users/ada/Library/Application Support/Herd/config/php/85:${folder.path}`,
  )
  assert.equal(
    settings,
    `zend_extension="/opt/php/xdebug.so"
xdebug.mode=debug
xdebug.start_with_request=yes
xdebug.client_host=127.0.0.1
xdebug.client_port=52011
xdebug.connect_timeout_ms=2000
xdebug.discover_client_host=0
xdebug.log=
xdebug.log_level=0
xdebug.idekey=
xdebug.cloud_id=
xdebug.use_compression=0
xdebug.control_socket=off
opcache.jit=disable
opcache.jit_buffer_size=0
opcache.preload=
`,
  )
})

// Value: protects=the settings that only a web server needs stand behind the common ones and never reach a test, and a program without a debugger runs with the learner's own; fails_when=a test loses its OPcache, or a server without Xdebug gets a debugger's settings; no_claim=what PHP does with them
test('a run adds its own settings, and a PHP without a debugger gets none', async (context) => {
  // Arrange
  const server = await PhpRunFolder.create(INSTALLATION, {
    settings: ['opcache.enable=0'],
  })
  context.after(() => server.remove())
  const plain = await PhpRunFolder.create(undefined)
  context.after(() => plain.remove())

  // Act
  await server.writeSettings(52_011)
  const settings = readFileSync(join(server.path, 'codebook.ini'), 'utf8')

  // Assert
  assert.match(settings, /\nopcache\.preload=\nopcache\.enable=0\n$/)
  await assert.rejects(
    plain.writeSettings(52_011),
    /This PHP runs with the settings of the learner\./,
  )
  assert.equal(existsSync(join(plain.path, 'codebook.ini')), false)
})

// Value: protects=an Xdebug that PHP loads by itself is not loaded twice, which would be a warning in the test's output, and a PHP without a settings folder gets no empty one; fails_when=the line stands there all the same, or the value begins with a colon; no_claim=none
test('an Xdebug of the learner’s settings is not loaded a second time', async (context) => {
  // Arrange
  const folder = await PhpRunFolder.create({
    ...INSTALLATION,
    xdebug: { ...INSTALLATION.xdebug, isLoaded: true },
    scanPath: '',
  })
  context.after(() => folder.remove())

  // Act
  const scanPath = await folder.writeSettings(52_011)

  // Assert
  assert.equal(scanPath, folder.path)
  assert.match(
    readFileSync(join(folder.path, 'codebook.ini'), 'utf8'),
    /^xdebug\.mode=debug\n/,
  )
})

// Value: protects=a run after a killed editor can tell whose the folder is and which process the test was; fails_when=the folder stands without an owner, or names a process by its id alone; no_claim=what the later run does with it
test('the folder says whose it is before anything else, and which process the test is once it runs', async (context) => {
  // Arrange
  const child = await idleChild(context)
  const folder = await PhpRunFolder.create(INSTALLATION)
  context.after(() => folder.remove())
  const owner = (): unknown =>
    JSON.parse(readFileSync(join(folder.path, 'owner.json'), 'utf8'))
  const before = owner()

  // Act
  await folder.noteStarted(child.pid!)

  // Assert
  const host = {
    processId: process.pid,
    startedAt: await readProcessStart(process.pid),
  }
  assert.deepEqual(before, { host })
  assert.deepEqual(owner(), {
    host,
    test: {
      processId: child.pid,
      startedAt: await readProcessStart(child.pid!),
    },
  })
  assert.equal(statSync(folder.path).mode & 0o077, 0)
})

// Value: protects=a web server whose editor was killed before its process was noted is still known by its port; fails_when=the port is written down only once the server runs, or is lost with the note about its process; no_claim=what the later run does with it
test('the folder of a web server names its port before the server starts', async (context) => {
  // Arrange
  const child = await idleChild(context)
  const folder = await PhpRunFolder.create(undefined, { port: 52_011 })
  context.after(() => folder.remove())
  const portNamed = (): unknown =>
    JSON.parse(readFileSync(join(folder.path, 'owner.json'), 'utf8')).port
  const before = portNamed()

  // Act
  await folder.noteStarted(child.pid!)

  // Assert
  assert.equal(before, 52_011)
  assert.equal(portNamed(), 52_011)
})

// Value: protects=nothing of a run stays in the temporary folder, also when it is stopped while its settings or the note about its process are written; fails_when=a write that is under way or comes late keeps the folder, or settings that were not written pass for written, so PHP would start without its debugger; no_claim=a folder another program holds open
test('a removed folder stays removed', async (context) => {
  // Arrange
  const child = await idleChild(context)
  const folder = await PhpRunFolder.create(INSTALLATION)
  let wasNoted = false
  const underWay = folder.noteStarted(child.pid!).then(() => {
    wasNoted = true
  })
  // From the next turn on the note is being written.
  await nextTurn()

  // Act
  await folder.remove()
  const wasNotedBefore = wasNoted
  await underWay
  const late = await folder
    .writeSettings(52_012)
    .catch((error: Error) => error.message)

  // Assert
  assert.equal(wasNotedBefore, true)
  assert.equal(late, "The run's folder was removed.")
  assert.equal(existsSync(folder.path), false)
  assert.deepEqual(
    readdirSync(join(folder.path, '..')).filter((name) =>
      folder.path.endsWith(name),
    ),
    [],
  )
})

// Value: protects=a test that a killed editor left behind can still be ended when the Mac was at full load at its start; fails_when=the start is asked for with the 3 s of a look at another window's process, so the note names the test without its start and no later run may end it; no_claim=a system that takes more than 15 s
test('the folder says when the test was started although a busy system tells it late', async (context) => {
  // Arrange
  const folder = await PhpRunFolder.create(INSTALLATION, {
    readStart: busyProcessStart(5_000),
  })
  context.after(() => folder.remove())

  // Act
  const noted = await folder.noteStarted(4_711)

  // Assert
  assert.deepEqual(noted, {
    processId: 4_711,
    startedAt: 'ps:Mon Dec 28 03:00:00 2026',
  })
})

// Value: protects=the next run can read whose a folder is, and at which port its server listens, also when the system never told when PHP was started; fails_when=the note about the process makes the whole record one that nobody reads; no_claim=what the next run does with it
test('a folder says whose it is although nobody can tell when PHP was started', async (context) => {
  // Arrange
  const folder = await PhpRunFolder.create(undefined, {
    port: 52_011,
    readStart: async () => undefined,
  })
  context.after(() => folder.remove())

  // Act
  await folder.noteStarted(4_711)
  const owner = phpRunOwnerSchema.parse(
    JSON.parse(readFileSync(join(folder.path, 'owner.json'), 'utf8')),
  )

  // Assert
  assert.equal(owner.port, 52_011)
  assert.equal(owner.host.processId, process.pid)
  assert.deepEqual(owner.test, { processId: 4_711 })
})

// Value: protects=a test that is over is told as over at once, also while the system still owes the answer about its start; fails_when=the folder's removal waits for the query's 15 s; no_claim=none
test('a folder goes at once although the system has not told when the test was started', async () => {
  // Arrange
  const { readStart, asked } = hangingProcessStart()
  const folder = await PhpRunFolder.create(INSTALLATION, { readStart })
  const underWay = folder.noteStarted(4_711)
  await asked

  // Act
  await folder.remove()

  // Assert
  assert.equal(existsSync(folder.path), false)
  assert.deepEqual(await underWay, { processId: 4_711, startedAt: undefined })
})
