import assert from 'node:assert/strict'
import { type ChildProcess, execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'

import { PHP_RUN_FOLDER_PREFIX } from '../constants'
import type { DevelopmentApp } from '../developmentServerAdapter'
import { StudyError } from '../errors'
import { planLaravelSetupPage } from '../laravelSetupPage'
import { PHP_RUN_OWNER_FILE, phpRunOwnerSchema } from '../phpRunOwnerSchema'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { acceptsConnection } from '../utils/acceptsConnection'
import { isProcessGone } from '../utils/isProcessGone'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import { readHotFile } from '../utils/laravelHotFile'
import { removeLeftPhpRuns } from '../utils/removeLeftPhpRuns'

import { createViteRepository } from './utils/createViteRepository'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import {
  startBothServers,
  startLaravelVite,
  writeLaravelApplication,
} from './utils/laravelRealRun'
import { NO_PHP } from './utils/phpOnThisMachine'
import { runFolders } from './utils/phpTestRunHarness'

// Every PHP run first removes what a killed editor left in the temporary folder, also a run of another test file. So this file, and the editors it starts, have a temporary folder of their own.
const OWN_TEMPORARY_FOLDER = mkdtempSync(join(tmpdir(), 'codebook-killed-'))
process.env.TMPDIR = OWN_TEMPORARY_FOLDER
after(() => rmSync(OWN_TEMPORARY_FOLDER, { recursive: true, force: true }))

/** A small Laravel application whose Vite is a stand-in with laravel-vite-plugin's habits, or whose pages use none. */
async function application(context: TestContext, usesVite = true) {
  const repository = await createViteRepository(context)
  await writeLaravelApplication(repository.root)
  if (!usesVite) rmSync(join(repository.root, 'resources/views/app.blade.php'))
  await repository.behave({ port: await freeLoopbackPort(), laravelPlugin: {} })
  const files = (): string[] =>
    readdirSync(join(repository.root, 'public')).toSorted()
  return { root: repository.root, before: files(), files }
}

/** Starts both servers and closes them when the test ends. */
async function bothServers(context: TestContext, root: string) {
  let app: DevelopmentApp | undefined
  const started = await startBothServers(
    root,
    context.signal,
    (given) => (app = given),
  )
  context.after(async () => {
    await started.server.stop()
    await app?.close()
  })
  return started
}

/** Whether something accepts at a port of this machine. */
const accepts = (port: number): Promise<boolean> =>
  acceptsConnection('127.0.0.1', port, 500, new AbortController().signal)

/** PHP as an editor process wrote it down in its run's folder. */
function writtenDown(editor: ChildProcess) {
  const parent = realpathSync(tmpdir())
  const [folder = ''] = readdirSync(parent)
    .filter((name) => name.startsWith(`${PHP_RUN_FOLDER_PREFIX}${editor.pid}-`))
    .map((name) => join(parent, name))
  const { test: php } = phpRunOwnerSchema.parse(
    JSON.parse(readFileSync(join(folder, PHP_RUN_OWNER_FILE), 'utf8')),
  )
  return { folder, processId: php?.processId ?? 0 }
}

/** Both servers in a process of their own, which stands for the editor and can be killed. */
async function editorWithServers(context: TestContext, root: string) {
  const editor = fork(
    join(__dirname, 'utils', 'laravelEditorProcess.js'),
    [root],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  )
  const [started] = (await once(editor, 'message')) as [
    { origin: string; vitePort: number; viteProcess: number },
  ]
  const php = writtenDown(editor)
  context.after(() => {
    editor.kill('SIGKILL')
    for (const group of [php.processId, started.viteProcess])
      if (!isProcessGroupGone(group)) process.kill(-group, 'SIGKILL')
    rmSync(php.folder, { recursive: true, force: true })
  })
  return {
    ...started,
    php,
    phpPort: Number(new URL(started.origin).port),
    kill: async (): Promise<void> => {
      const gone = once(editor, 'exit')
      editor.kill('SIGKILL')
      await gone
    },
  }
}

// Value: protects=the learner's project, disk, process list and ports are after a run what they were before; fails_when=a worker of PHP or Vite lives on, the hot file stays, or the run's folder does; no_claim=what the application itself writes
test(
  'a page run that is stopped leaves no server, no port, no folder and the web root as it was',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const { root, before, files } = await application(context)
    const { server, app, vitePort } = await bothServers(context, root)
    const phpPort = Number(new URL(server.origin).port)
    const answer = await server.answerOf('/', context.signal)
    const page = await fetch(`http://127.0.0.1:${phpPort}/`)
    const said = await page.text()
    const during = { files: files(), folders: runFolders().length }
    const workers = execFileSync('ps', ['-axo', 'pgid=,command='], {
      encoding: 'utf8',
      // The command lines of a busy machine are longer than Node's own limit of 1 MiB.
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\n')
      .filter((line) => line.includes(`-S 127.0.0.1:${phpPort}`)).length

    // Act
    const end = await server.stop()
    const phpAfter = await accepts(phpPort)
    await app.close()

    // Assert
    assert.deepEqual(answer, { status: 200 })
    assert.equal(said, `${server.origin} 4 off`)
    assert.deepEqual(during, { files: ['hot', ...before], folders: 1 })
    assert.ok(workers >= 4, `${workers} processes of PHP`)
    assert.match(server.outputTail(), /asked for \//)
    assert.doesNotMatch(server.outputTail(), /Accepted|URI:|Development Server/)
    assert.deepEqual(end, {})
    assert.equal(phpAfter, false)
    assert.equal(await accepts(vitePort), false)
    assert.deepEqual(files(), before)
    assert.deepEqual(runFolders(), [])
  },
)

// Value: protects=an application without a Vite has its page served by PHP alone, and an editor that is closed by force leaves no PHP behind there either; fails_when=a Vite is started, a hot file is written, or PHP lives on because no launcher watches over it; no_claim=what the application itself writes
test(
  'a page without a Vite runs on PHP alone, which ends with the run and with an editor that is killed',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const { root, before, files } = await application(context, false)
    const { server, app } = await bothServers(context, root)
    const answer = await server.answerOf('/', context.signal)
    const command = execFileSync(
      'ps',
      ['-ww', '-o', 'command=', '-p', String(app.pid)],
      { encoding: 'utf8' },
    )
    const during = files()

    // Act
    const end = await server.stop()
    await app.close()
    const editor = await editorWithServers(context, root)
    const servedByEditor = await accepts(editor.phpPort)
    await editor.kill()
    await waitUntil(
      () =>
        isProcessGroupGone(editor.php.processId) &&
        isProcessGone(editor.viteProcess),
      'PHP and its keeper to end',
      10_000,
    )

    // Assert
    assert.deepEqual(answer, { status: 200 })
    assert.match(command, /viteLauncher\.js \{"keepsGroupOnly":true\}\s*$/)
    assert.deepEqual(during, before)
    assert.deepEqual(end, {})
    assert.equal(isProcessGone(app.pid!), true)
    assert.equal(servedByEditor, true)
    assert.equal(await accepts(editor.phpPort), false)
    assert.deepEqual(files(), before)
  },
)

// Value: protects=a sign-in window whose page fails names the exception, and leaves as little as one that is closed; fails_when=the window opens on an error page, only a setup that went well is cleared, or the exception is lost; no_claim=none
test(
  'a sign-in page that fails ends the setup of a saved session with its exception, and leaves nothing',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const { root, before, files } = await application(context)
    const { signal } = context
    const setup = await planLaravelSetupPage({
      workspace: root,
      node: process.execPath,
      signInPath: '/boom',
      signal,
    })
    let app: DevelopmentApp | undefined
    context.after(() => app?.close())
    const vite = await startLaravelVite(root, signal, (given) => (app = given))

    // Act
    const failure = await setup.serve(vite).catch((error: unknown) => error)
    await setup.close()
    await vite.app.close()

    // Assert
    assert.ok(failure instanceof StudyError)
    assert.equal(
      failure.message,
      'The page /boom answered 500: PDOException: no such table: orders. Open the application as you usually do to see whether it runs, then start again.',
    )
    assert.deepEqual(files(), before)
    assert.deepEqual(runFolders(), [])
  },
)

// Value: protects=an editor that is closed by force leaves no web server on the learner's database, also while a request runs, and the next run clears the rest; fails_when=PHP or a worker of it lives on, or the folder stays for good; no_claim=what a request does in the moment until its server ends
test(
  'an editor that is killed takes both servers with it, and the next run removes its folder',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const { root, before, files } = await application(context)
    const editor = await editorWithServers(context, root)
    const slow = fetch(`http://127.0.0.1:${editor.phpPort}/slow`).then(
      () => 'answered',
      () => 'broken off',
    )
    await waitUntil(
      () => existsSync(join(root, 'storage/slow')),
      'the slow request',
      10_000,
    )

    // Act
    await editor.kill()
    await waitUntil(
      () =>
        isProcessGroupGone(editor.php.processId) &&
        isProcessGone(editor.viteProcess),
      'both servers to end',
      10_000,
    )
    const folderAfterKill = existsSync(editor.php.folder)
    await removeLeftPhpRuns()

    // Assert
    assert.equal(await slow, 'broken off')
    assert.equal(readFileSync(join(root, 'storage/slow'), 'utf8'), 'began')
    assert.equal(await accepts(editor.phpPort), false)
    assert.deepEqual(files(), before)
    assert.equal(folderAfterKill, true)
    assert.equal(existsSync(editor.php.folder), false)
  },
)

// Value: protects=a server that lost its editor and its launcher together is found by the next run, and the address it left keeps no run from starting; fails_when=it runs on for good, or a dead address counts as the learner's dev server; no_claim=none
test(
  'when the editor and the Vite launcher are killed together, the next run ends PHP and takes the hot file for left',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const { root } = await application(context)
    const editor = await editorWithServers(context, root)
    const log: string[] = []

    // Act
    process.kill(editor.viteProcess, 'SIGKILL')
    await editor.kill()
    const runsOn = await accepts(editor.phpPort)
    await removeLeftPhpRuns({ log: (line) => log.push(line) })
    const hotFile = await readHotFile(root)

    // Assert
    assert.equal(runsOn, true)
    assert.equal(isProcessGroupGone(editor.php.processId), true)
    assert.deepEqual(log, [
      `Ended a PHP program that an editor window left running when it was closed by force (process ${editor.php.processId}).`,
    ])
    assert.equal(existsSync(editor.php.folder), false)
    assert.deepEqual(hotFile, {
      kind: 'left',
      text: `http://127.0.0.1:${editor.vitePort}`,
    })
  },
)
