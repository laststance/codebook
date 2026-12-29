import assert from 'node:assert/strict'
import { once } from 'node:events'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import {
  HotFileKeeper,
  readHotFile,
  requireIdleHotFile,
  requireStillIdleHotFile,
} from '../utils/laravelHotFile'

import { folderWith } from './utils/folderWith'
import { freeLoopbackPort } from './utils/freeLoopbackPort'

/** An application with a web root, and this text in `public/hot`. */
async function application(context: TestContext, hot?: string) {
  const project = await folderWith({
    'public/index.php': '<?php\n',
    ...(hot === undefined ? {} : { 'public/hot': hot }),
  })
  context.after(() => project.dispose())
  const path = project.at('public/hot')
  return {
    ...project,
    path,
    hot: (): string | undefined =>
      existsSync(path) ? readFileSync(path, 'utf8') : undefined,
  }
}

/** A dev server that accepts, as the learner's own does; `end` lets it go, and no other test gets its port meanwhile. */
async function listening(context: TestContext) {
  const port = await freeLoopbackPort()
  const server = createServer()
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => server.close())
  return {
    address: `http://127.0.0.1:${port}`,
    end: () => new Promise((resolve) => server.close(resolve)),
  }
}

/** The refusal of a promise as its reason and its sentence. */
const refusalOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'accepted',
    (error: unknown) => {
      assert.ok(error instanceof StudyError)
      return `${error.code} ${String(error.details?.reason)}: ${error.message}`
    },
  )

const ODD =
  'LARAVEL_REFUSED web-root: `public/hot` of this project is a link or no ordinary file, so starting Vite could overwrite something else. Remove it, then start again. Nothing of the project was run.'

/** `public` itself is the link: the learner may not be told to remove that. */
const ODD_WEB_ROOT =
  'LARAVEL_REFUSED web-root: The folder `public` of this project is a link or no folder, and Vite writes `public/hot` into it. Codebook starts Vite only for a project whose `public` is a folder of its own. Leave it as it is: this page cannot be run yet. Nothing of the project was run.'

// Value: protects=the learner's running dev server keeps the file by which their application finds it; fails_when=a second Vite is started beside it, whose end removes the file, or a file that a killed server left keeps every run from starting; no_claim=a `hotFile` that the project's Vite config names, which laravelForeignDevFiles.test.ts has
test('a dev server that still answers refuses the run and keeps its file, and one that is gone does not', async (context) => {
  // Arrange
  const learners = await listening(context)
  const running = await application(context, learners.address)
  const gone = await listening(context)
  await gone.end()
  const left = await application(context, `${gone.address}\n`)
  const none = await application(context)
  const words = await application(context, 'somewhere')

  // Act
  const refusal = await refusalOf(requireIdleHotFile(running.folder))
  const states = await Promise.all(
    [running, left, none, words].map(({ folder }) => readHotFile(folder)),
  )

  // Assert
  assert.equal(
    refusal,
    `LARAVEL_REFUSED dev-server-running: A Vite dev server is running for this project at ${learners.address} (\`public/hot\`), started by you or by a Codebook run of another window. A second one would take that file away from it. Stop it (Ctrl+C where \`composer dev\` or \`npm run dev\` runs), then start again. Nothing of the project was run.`,
  )
  assert.equal(running.hot(), learners.address)
  assert.deepEqual(states, [
    { kind: 'in-use', address: learners.address },
    { kind: 'left', text: gone.address },
    { kind: 'absent' },
    { kind: 'left', text: 'somewhere' },
  ])
})

// Value: protects=a file of the learner somewhere else, which Vite would overwrite and delete through the name `public/hot`; fails_when=a link, a second name or a folder passes for the file of a dev server; no_claim=what happens to the file after this look
test('a hot file that leads somewhere else refuses the run, and nothing is written through it', async (context) => {
  // Arrange
  const linked = await application(context)
  writeFileSync(linked.at('notes.txt'), 'mine')
  symlinkSync(linked.at('notes.txt'), linked.path)
  const dangling = await application(context)
  symlinkSync(dangling.at('nowhere'), dangling.path)
  const twoNames = await application(context, 'http://127.0.0.1:1')
  linkSync(twoNames.path, twoNames.at('other'))
  const folder = await application(context)
  mkdirSync(folder.path)
  const long = await application(context, 'x'.repeat(4_097))
  const elsewhere = await application(context)
  const linkedRoot = await folderWith({ artisan: '' })
  context.after(() => linkedRoot.dispose())
  symlinkSync(elsewhere.at('public'), linkedRoot.at('public'))

  // Act
  const refusals = await Promise.all(
    [linked, dangling, twoNames, folder, long, linkedRoot].map((project) =>
      refusalOf(readHotFile(project.folder)),
    ),
  )

  // Assert
  assert.deepEqual(refusals, [...Array(5).fill(ODD), ODD_WEB_ROOT])
  assert.equal(readFileSync(linked.at('notes.txt'), 'utf8'), 'mine')
})

// Value: protects=the file of a dev server that writes it while Codebook still asks the address that stood there before; fails_when=its time counts as the one of a file that nobody wants, so the run's Vite takes it away; no_claim=what the launcher does with the time, which laravelForeignDevFiles.test.ts has
test('the last look tells when the file was written that it asked about', async (context) => {
  // Arrange
  const gone = await listening(context)
  await gone.end()
  const project = await application(context, gone.address)
  utimesSync(project.path, 1_000, 1_000)

  // Act
  const looking = requireStillIdleHotFile(project.folder)
  writeFileSync(project.path, 'http://127.0.0.1:5999')
  const times = await looking

  // Assert
  assert.deepEqual(times, { 'public/hot': 1_000_000 })
})

// Value: protects=what a link leads to, when the hot file became one while the project's config was read, and a true word about what ran by then; fails_when=Vite writes through it, or the chat is told that nothing of the project was run; no_claim=none
test('a hot file that became a link by the last look ends the start', async (context) => {
  // Arrange
  const project = await application(context)
  writeFileSync(project.at('notes.txt'), 'mine')
  symlinkSync(project.at('notes.txt'), project.path)

  // Act
  const answer = await refusalOf(requireStillIdleHotFile(project.folder))

  // Assert
  assert.equal(
    answer,
    "LARAVEL_SERVER_FAILED hot-file: `public/hot` of this project is a link or no ordinary file by now, so Vite would write over something else. The project's Vite config ran for it; PHP and the page did not start.",
  )
  assert.equal(readFileSync(project.at('notes.txt'), 'utf8'), 'mine')
})

// Value: protects=the page finds its modules: a project whose plugin writes another file or none is told before the browser opens; fails_when=the run goes on with a page without styles and scripts; no_claim=none
test('a Vite whose address is not in the hot file ends the run with what to look at', async (context) => {
  // Arrange
  const own = await application(context, 'http://127.0.0.1:5173')
  const missing = await application(context)
  const sentence =
    "LARAVEL_SERVER_FAILED hot-file: Vite started, but `public/hot` does not name its address, so Laravel would not find the page's modules. The project's `vite.config` has to use laravel-vite-plugin with its default hot file."

  // Act
  const answers = await Promise.all([
    refusalOf(new HotFileKeeper(own.folder).takeOwn('http://127.0.0.1:5173')),
    refusalOf(new HotFileKeeper(own.folder).takeOwn('http://127.0.0.1:5174')),
    refusalOf(
      new HotFileKeeper(missing.folder).takeOwn('http://127.0.0.1:5173'),
    ),
  ])

  // Assert
  assert.deepEqual(answers, ['accepted', sentence, sentence])
})

// Value: protects=the application works as before once the run is over: no address of the run stays, and that of a server somebody started meanwhile does; fails_when=a killed Vite leaves an address that answers no more, or another server's file goes with it; no_claim=what the end of a Vite that was not killed does, which laravelViteLaunch.test.ts has
test('once Vite is gone only the run’s own address is removed', async (context) => {
  // Arrange
  const settledWith = async (text: string | undefined) => {
    const project = await application(context, 'http://127.0.0.1:5173')
    const keeper = new HotFileKeeper(project.folder)
    await keeper.takeOwn('http://127.0.0.1:5173')
    if (text === undefined) rmSync(project.path)
    else writeFileSync(project.path, text)
    // Act
    await keeper.settle()
    return project.hot()
  }
  const refused = await application(context, 'http://127.0.0.1:5999')
  await new HotFileKeeper(refused.folder).settle()

  // Assert
  assert.equal(await settledWith('http://127.0.0.1:5173'), undefined)
  assert.equal(await settledWith(undefined), undefined)
  assert.equal(
    await settledWith('http://127.0.0.1:5174'),
    'http://127.0.0.1:5174',
  )
  // A run whose Vite never listened has no address of its own.
  assert.equal(refused.hot(), 'http://127.0.0.1:5999')
})
