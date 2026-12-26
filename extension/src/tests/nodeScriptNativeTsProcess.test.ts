import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import { NODE_SCRIPT_HISTORY_DIRECTORY } from '../constants'
import { StudyError } from '../errors'
import type { NodeScriptConfiguration } from '../nodeScriptConfigSchemas'
import { nodeScriptHistoryHeaderFormatOf } from '../nodeScriptHistorySchemas'
import { NodeScriptHistorySinkImpl } from '../nodeScriptHistorySink'
import { nodeScriptStorageDescriptor } from '../nodeScriptStorageDescriptor'
import { NodeHistoryStore } from '../nodeTestHistoryStore'
import {
  createOwnedNodeScriptRun,
  type NodeScriptRunDependencies,
} from '../ownedNodeScriptRun'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildNodeScriptHistoryHeader } from '../utils/buildNodeScriptHistoryHeader'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import { launchNodeServer } from '../utils/launchNodeServer'
import { createCliArgSanitizer } from '../utils/maskRustBinArgValues'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'

import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { realNodeServerDependencies } from './utils/realNodeServerDependencies'
import { removeTestFolder } from './utils/removeTestFolder'

/** Waits until the run's view satisfies `condition` within a bounded deadline, always unsubscribing on completion or timeout. */
function untilView(
  run: ReturnType<typeof createOwnedNodeScriptRun>,
  condition: (view: ReturnType<typeof run.view>) => boolean,
  description = 'node-script run view condition',
  timeoutMs = 15_000,
) {
  if (condition(run.view())) return Promise.resolve(run.view())
  return new Promise<ReturnType<typeof run.view>>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      subscription.dispose()
      reject(
        new Error(
          `Timed out after ${timeoutMs} ms waiting for ${description} (last state: ${run.view().state}).`,
        ),
      )
    }, timeoutMs)
    const subscription = run.onDidChange(() => {
      if (settled) return
      if (!condition(run.view())) return
      settled = true
      clearTimeout(timer)
      subscription.dispose()
      resolve(run.view())
    })
  })
}

/** Bounds a promise wait with a descriptive unmet-condition error and cleans up its timer when settled. */
function waitBounded<T>(
  promise: Promise<T>,
  description: string,
  timeoutMs = 15_000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out after ${timeoutMs} ms waiting for ${description}.`,
        ),
      )
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** Creates an isolated real Node 24 repository fixture and owned script run with zero `node_modules/tsx`. */
async function createRealNativeScriptFixture(
  t: TestContext,
  input: {
    files: Record<string, string>
    entry: string
    stopFile: string
    stopLineText: string
    inspect: string
    args?: string[]
    libraryHookFile?: string
    history?: NodeScriptHistorySinkImpl
  },
) {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-node24-native-ts-')),
  )
  t.after(() => removeTestFolder(workspace))
  for (const [relativePath, content] of Object.entries(input.files)) {
    const fullPath = join(workspace, relativePath)
    await mkdir(dirname(fullPath), { recursive: true })
    await writeFile(fullPath, content)
  }
  const stopSource = await readFile(join(workspace, input.stopFile), 'utf8')
  const stopLine =
    stopSource.split('\n').findIndex((row) => row === input.stopLineText) + 1
  assert.ok(stopLine > 0, `stop line not found: ${input.stopLineText}`)
  const sourceHash = sha256(stopSource)

  const configuration: NodeScriptConfiguration = {
    version: 1,
    adapter: 'node-script',
    book: { bookId: 'native-ts', revision: 1, nodeId: 'run', anchorIndex: 0 },
    packageRoot: '.',
    entry: input.entry,
    loader: 'node',
    ...(input.args ? { args: input.args } : {}),
    ...(input.libraryHookFile ? { library: { packageRoot: 'pkg' } } : {}),
    source: {
      path: input.stopFile,
      hash: sourceHash,
      line: stopLine,
      column: 1,
    },
    inspections: [{ path: input.inspect, mode: 'value', required: true }],
  }

  const events: Array<{ type: string; detail: unknown }> = []
  const real = realNodeServerDependencies(
    { executable: process.execPath, version: process.versions.node },
    20_000,
    new Map(),
  )
  let debuggerSession: ReturnType<typeof real.createDebugger> | undefined
  let stderrAccumulated = ''
  let disconnectReleased = false
  let rejectAttachOnDisconnect: ((error: Error) => void) | undefined
  const dependencies: NodeScriptRunDependencies = {
    ...real,
    resolveLaunch: resolveNodeServerLaunch,
    createDebugger: (debuggerInput) => {
      const inner = real.createDebugger(debuggerInput)
      debuggerSession = {
        ...inner,
        attach: (attachInput): Promise<void> =>
          new Promise<void>((resolve, reject) => {
            rejectAttachOnDisconnect = reject
            const onAbort = (): void =>
              reject(new Error('Debugger attach aborted.'))
            attachInput.signal.addEventListener('abort', onAbort, {
              once: true,
            })
            inner.attach(attachInput).then(
              () => {
                rejectAttachOnDisconnect = undefined
                attachInput.signal.removeEventListener('abort', onAbort)
                resolve()
              },
              (error: unknown) => {
                rejectAttachOnDisconnect = undefined
                attachInput.signal.removeEventListener('abort', onAbort)
                reject(error)
              },
            )
          }),
      }
      return debuggerSession
    },
    readListeningPorts: async () => [],
    confirmRun: async () => true,
    ...(input.libraryHookFile
      ? {
          prepareLibrary: async () => ({
            nodeArguments: [
              '--import',
              pathToFileURL(join(workspace, input.libraryHookFile!)).href,
            ],
            facts: {
              package: '@probe/lib',
              version: '1.0.0',
              packageRoot: 'pkg',
              revision: 'abc1234',
              dirty: false,
              packageManager: { name: 'pnpm', version: '12.0.0' },
              buildMs: 1,
              packMs: 1,
              tarballSha256: sha256('tarball'),
              installedVersion: null,
            },
            finishObservation: async () => ({
              loaded: true,
              loadCount: 1,
              otherCopyLoaded: false,
              observation: 'complete',
            }),
            dispose: async () => ({ cleanup: 'removed' }),
          }),
        }
      : {}),
  }

  const run = createOwnedNodeScriptRun({
    workspace,
    configuration,
    record: (type, detail) => {
      events.push({ type, detail })
      if (type !== 'node-server.output') return
      const channel = Reflect.get(detail as object, 'channel')
      const text = String(Reflect.get(detail as object, 'text'))
      if (channel === 'stderr') stderrAccumulated += text
      // Accumulate stderr across chunk boundaries (known-value holdback can split the disconnect line) and mimic js-debug auto-disconnect on exit.
      if (
        !disconnectReleased &&
        stderrAccumulated.includes('Waiting for the debugger to disconnect')
      ) {
        disconnectReleased = true
        void debuggerSession?.release().then(() => {
          rejectAttachOnDisconnect?.(
            new Error('Node exited before entry pause.'),
          )
        })
      }
    },
    citedSources: [],
    runId: randomUUID(),
    history: input.history,
    dependencies,
  })
  t.after(() => run.stop().catch(() => undefined))
  return { workspace, run, events, configuration, sourceHash, stopLine }
}

test('real Node 24 subprocess runs .mts with loader node (no tsx), passes trailing flag/empty/spaced args verbatim without injection, and masks sentinels end-to-end', async (t) => {
  // Arrange
  const sentinel = 'sentinel-mts-77319'
  const declaredArgs = [
    '--inspect',
    '--preload',
    'evil.js',
    '',
    'a b',
    '--token',
    sentinel,
  ]
  const argvDumpFile = join(
    await realpath(await mkdtemp(join(tmpdir(), 'codebook-argv-dump-'))),
    'argv.json',
  )
  t.after(() => removeTestFolder(dirname(argvDumpFile)))

  const { learningDirectory, repository } = await openServerRepository(t)
  const store = new NodeHistoryStore(
    {
      ...nodeScriptStorageDescriptor,
      stampHeader: (input) => ({
        ...input,
        formatVersion: nodeScriptHistoryHeaderFormatOf(input),
      }),
    },
    learningDirectory,
    repository.scriptHistories.workspaceKey,
  )

  const scriptSource = `import { writeFileSync } from 'node:fs'
interface Summary { count: number; tokenCopy: string }
const rawArgs: readonly string[] = process.argv.slice(2)
writeFileSync(${JSON.stringify(argvDumpFile)}, JSON.stringify(rawArgs))
const summary: Summary = { count: rawArgs.length, tokenCopy: rawArgs[6] ?? '' }
const inspectToken: string = summary.tokenCopy
// Split sentinel across two stdout writes and also print to stderr.
process.stdout.write('part1 sentinel-mts-')
await new Promise((resolve) => setTimeout(resolve, 25))
process.stdout.write('77319 evil.js a b\\n')
process.stderr.write('err ' + inspectToken + '\\n')
console.log('count', summary.count)
`

  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const sourceHash = sha256(scriptSource)
  const writer = await store.start(
    buildNodeScriptHistoryHeader({
      workspaceKey: repository.scriptHistories.workspaceKey,
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 17, 15, 30, 0),
      packageRoot: '.',
      entry: 'scripts/soak.mts',
      loader: 'node',
      declaredStops: [{ path: 'scripts/soak.mts', line: 6 }],
      sourceHashes: [{ path: 'scripts/soak.mts', hash: sourceHash }],
      repositoryRevision: { revision: 'abc1234', dirty: false },
      argCount: declaredArgs.length,
    }),
  )
  const sink = new NodeScriptHistorySinkImpl({
    writer,
    sanitize: createCliArgSanitizer((text) => text, declaredArgs),
    hidePathRoots: (text) => text,
  })

  const { run, events } = await createRealNativeScriptFixture(t, {
    files: { 'scripts/soak.mts': scriptSource },
    entry: 'scripts/soak.mts',
    stopFile: 'scripts/soak.mts',
    stopLineText: "process.stdout.write('part1 sentinel-mts-')",
    inspect: 'inspectToken',
    args: declaredArgs,
    history: sink,
  })

  // Act
  await run.prepare()
  const paused = await untilView(run, (view) => view.state === 'paused')
  assert.ok(paused.pause)
  await run.continue(paused.pause)
  const ended = await untilView(run, (view) => view.end !== undefined)
  const pid = ended.pid!
  sink.flush()
  await writer.seal()

  const receivedArgv = JSON.parse(
    await readFile(argvDumpFile, 'utf8'),
  ) as string[]
  const folder = join(learningDirectory, NODE_SCRIPT_HISTORY_DIRECTORY, studyId)
  const headerDisk = await readFile(join(folder, 'header.json'), 'utf8')
  const eventsDisk = await readFile(join(folder, 'events.jsonl'), 'utf8')
  const reopened = await store.read(studyId)
  const serializedReopened = JSON.stringify(reopened)
  const serializedEvents = JSON.stringify(events)
  const startedEvent = events.find(
    (event) => event.type === 'node-server.started',
  )

  // Assert — exact argv received with zero option injection.
  assert.deepEqual(receivedArgv, declaredArgs)
  assert.equal(ended.state, 'ended')
  assert.equal(ended.end?.kind, 'exited')
  assert.equal(ended.end?.exitCode, 0)
  assert.deepEqual(ended.end?.stopsNeverReached, [])
  assert.equal(paused.captures[0]?.path, 'scripts/soak.mts')
  assert.equal(paused.captures[0]?.facts['value:inspectToken'], '[masked]')
  assert.equal(isProcessGroupGone(pid), true)

  // Assert — start journal records scriptArgCount only and omits raw args.
  assert.equal(Reflect.get(startedEvent?.detail as object, 'scriptArgCount'), 7)
  assert.equal(Reflect.get(startedEvent?.detail as object, 'loader'), 'node')

  // Assert — zero leaks of the sentinel across live view, events, header, events.jsonl, and reopened history; what the script printed of its ordinary arguments stays.
  assert.equal(serializedReopened.includes('evil.js a b'), true)
  for (const secret of [sentinel]) {
    assert.equal(
      JSON.stringify({ paused, ended }).includes(secret),
      false,
      `view leaked ${secret}`,
    )
    assert.equal(
      serializedEvents.includes(secret),
      false,
      `events leaked ${secret}`,
    )
    assert.equal(headerDisk.includes(secret), false, `header leaked ${secret}`)
    assert.equal(
      eventsDisk.includes(secret),
      false,
      `events.jsonl leaked ${secret}`,
    )
    assert.equal(
      serializedReopened.includes(secret),
      false,
      `reopened leaked ${secret}`,
    )
  }
  const parsedHeader = JSON.parse(headerDisk) as {
    formatVersion: number
    argCount?: number
  }
  assert.equal(parsedHeader.formatVersion, 3)
  assert.equal(parsedHeader.argCount, 7)
  assert.equal(headerDisk.includes('"args"'), false)
  assert.ok(ended.end?.output.tail.includes('count 7'))
})

test('real Node 24 subprocess runs .cts with loader node (no tsx) and pauses at exact line', async (t) => {
  // Arrange
  const scriptSource = `const factor: number = 4
const answer: number = factor * 5
console.log('cts-answer', answer)
`
  const { run } = await createRealNativeScriptFixture(t, {
    files: { 'scripts/calc.cts': scriptSource },
    entry: 'scripts/calc.cts',
    stopFile: 'scripts/calc.cts',
    stopLineText: "console.log('cts-answer', answer)",
    inspect: 'answer',
    args: ['--fast'],
  })

  // Act
  await run.prepare()
  const paused = await untilView(run, (view) => view.state === 'paused')
  assert.ok(paused.pause)
  await run.continue(paused.pause)
  const ended = await untilView(run, (view) => view.end !== undefined)

  // Assert
  assert.equal(paused.captures[0]?.facts['value:answer'], '20')
  assert.equal(ended.end?.kind, 'exited')
  assert.equal(ended.end?.exitCode, 0)
  assert.ok(ended.end?.output.tail.includes('cts-answer 20'))
})

test('real Node 24 subprocess runs .mts with loader node alongside library registerHooks --import', async (t) => {
  // Arrange
  const hookSource = `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@probe/lib') {
      return { url: pathToFileURL(join(here, 'lib-impl.mjs')).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
`
  const libImpl = `export function doubleValue(n) { return n * 2 }\n`
  const entrySource = `import { doubleValue } from '@probe/lib'
const input: number = 21
const doubled: number = doubleValue(input)
console.log('hooked', doubled)
`

  const { run } = await createRealNativeScriptFixture(t, {
    files: {
      'hook.mjs': hookSource,
      'lib-impl.mjs': libImpl,
      'scripts/with-lib.mts': entrySource,
    },
    entry: 'scripts/with-lib.mts',
    stopFile: 'scripts/with-lib.mts',
    stopLineText: "console.log('hooked', doubled)",
    inspect: 'doubled',
    args: ['--check'],
    libraryHookFile: 'hook.mjs',
  })

  // Act
  await run.prepare()
  const paused = await untilView(run, (view) => view.state === 'paused')
  assert.ok(paused.pause)
  await run.continue(paused.pause)
  const ended = await untilView(run, (view) => view.end !== undefined)

  // Assert
  assert.equal(paused.captures[0]?.facts['value:doubled'], '42')
  assert.equal(ended.end?.kind, 'exited')
  assert.equal(ended.end?.exitCode, 0)
  assert.ok(ended.end?.output.tail.includes('hooked 42'))
})

test('real Node 24 subprocess surfaces non-erasable TypeScript syntax and extensionless ESM import failures truthfully in output tail', async (t) => {
  // Arrange 1: top-level non-erasable `enum` under `loader: "node"` fails during ESM translate before entry pause and surfaces Node's exact diagnostic.
  const enumScript = `enum Mode { Fast = 1 }\nconst mode: number = Mode.Fast\nconsole.log(mode)\n`
  const enumFixture = await createRealNativeScriptFixture(t, {
    files: { 'scripts/bad-enum.mts': enumScript },
    entry: 'scripts/bad-enum.mts',
    stopFile: 'scripts/bad-enum.mts',
    stopLineText: 'console.log(mode)',
    inspect: 'mode',
  })

  // Act 1
  const enumFailure = await enumFixture.run
    .prepare()
    .catch((error: unknown) => error)

  // Assert 1
  assert.ok(enumFailure instanceof StudyError)
  assert.equal(enumFailure.code, 'SERVER_EXITED')
  assert.match(enumFailure.message, /ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX/)
  assert.doesNotMatch(enumFailure.message, /Codebook bug/i)

  // Arrange 2: top-level extensionless ESM relative import under `loader: "node"` fails during module resolution before entry pause.
  const missingExtScript = `import { value } from './helper'\nconst out: number = value\nconsole.log(out)\n`
  const extFixture = await createRealNativeScriptFixture(t, {
    files: {
      'scripts/helper.mts': 'export const value: number = 9\n',
      'scripts/missing-ext.mts': missingExtScript,
    },
    entry: 'scripts/missing-ext.mts',
    stopFile: 'scripts/missing-ext.mts',
    stopLineText: 'console.log(out)',
    inspect: 'out',
  })

  // Act 2
  const extFailure = await extFixture.run
    .prepare()
    .catch((error: unknown) => error)

  // Assert 2
  assert.ok(extFailure instanceof StudyError)
  assert.equal(extFailure.code, 'SERVER_EXITED')
  assert.match(extFailure.message, /ERR_MODULE_NOT_FOUND/)

  // Arrange 3: post-release dynamic import of a non-erasable `enum` module ends as a script exit carrying `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` in `end.output.tail`.
  const dynamicCaller = `const tag: string = 'before-import'\nconsole.log(tag)\nawait import('./bad-enum.mts')\n`
  const dynamicFixture = await createRealNativeScriptFixture(t, {
    files: {
      'scripts/caller.mts': dynamicCaller,
      'scripts/bad-enum.mts': enumScript,
    },
    entry: 'scripts/caller.mts',
    stopFile: 'scripts/caller.mts',
    stopLineText: 'console.log(tag)',
    inspect: 'tag',
  })

  // Act 3
  await dynamicFixture.run.prepare()
  const dynamicPaused = await untilView(
    dynamicFixture.run,
    (view) => view.state === 'paused',
  )
  assert.ok(dynamicPaused.pause)
  await dynamicFixture.run.continue(dynamicPaused.pause)
  const dynamicEnded = await untilView(
    dynamicFixture.run,
    (view) => view.end !== undefined,
  )

  // Assert 3
  assert.equal(dynamicEnded.state, 'ended')
  assert.equal(dynamicEnded.end?.kind, 'exited')
  assert.equal(dynamicEnded.end?.exitCode, 1)
  assert.match(
    dynamicEnded.end?.output.tail ?? '',
    /ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX/,
  )
})

test('real Node 24 subprocess with args and surviving helper holding pipe settles cleanly and releases process group', async (t) => {
  // Arrange
  const scriptSource = `import { spawn } from 'node:child_process'
const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] })
helper.unref()
const flag: string = process.argv[2] ?? ''
console.log('started-helper', helper.pid, flag)
`
  const { run } = await createRealNativeScriptFixture(t, {
    files: { 'scripts/with-helper.mts': scriptSource },
    entry: 'scripts/with-helper.mts',
    stopFile: 'scripts/with-helper.mts',
    stopLineText: "console.log('started-helper', helper.pid, flag)",
    inspect: 'flag',
    args: ['--fast'],
  })

  // Act
  await run.prepare()
  const paused = await untilView(run, (view) => view.state === 'paused')
  assert.ok(paused.pause)
  await run.continue(paused.pause)
  const ended = await untilView(run, (view) => view.end !== undefined)
  const pid = ended.pid!

  // Assert
  assert.equal(paused.captures[0]?.facts['value:flag'], '--fast')
  assert.equal(ended.state, 'ended')
  assert.equal(ended.end?.kind, 'exited')
  assert.equal(ended.end?.exitCode, 0)
  assert.equal(isProcessGroupGone(pid), true)
})

test('real Node 24 subprocess runs plain .ts entry with loader node (no tsx) and pauses via Debugger.setBreakpointByUrl', async (t) => {
  // Arrange
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-node24-plain-ts-')),
  )
  t.after(() => removeTestFolder(workspace))
  const entryPath = join(workspace, 'scripts/plain.ts')
  await mkdir(dirname(entryPath), { recursive: true })
  await writeFile(
    entryPath,
    `const label: string = process.argv[2] ?? ''\nconst lengthValue: number = label.length\nconsole.log('ts-length', lengthValue)\n`,
  )
  const resolved = await resolveNodeServerLaunch(workspace, {
    packageRoot: '.',
    entry: 'scripts/plain.ts',
    loader: 'node',
  })
  const proc = await launchNodeServer(
    {
      ...resolved,
      scriptArgs: ['--fast'],
      workspace,
      node: { executable: process.execPath, version: process.versions.node },
    },
    () => undefined,
  )
  t.after(() => proc.close().catch(() => undefined))

  // Act
  const endpoint = await proc.inspectorEndpoint(AbortSignal.timeout(15_000))
  const cdp = await Cdp.connect(endpoint, () => undefined)
  t.after(() => cdp.close())
  let pauseCount = 0
  let pausedLine: number | undefined
  let evaluatedFlag: unknown
  let resolveHit = (): void => undefined
  let rejectHit: (error: unknown) => void = () => undefined
  const hitStop = new Promise<void>((resolve, reject) => {
    resolveHit = resolve
    rejectHit = reject
  })
  let resolveEntry = (): void => undefined
  const hitEntry = new Promise<void>((resolve) => {
    resolveEntry = resolve
  })
  cdp.on('Debugger.paused', (event) => {
    pauseCount += 1
    if (pauseCount === 1) {
      resolveEntry()
      return
    }
    pausedLine = (event.callFrames[0]?.location.lineNumber ?? -1) + 1
    const frameId = event.callFrames[0]?.callFrameId
    if (!frameId) {
      rejectHit(
        new Error('Debugger.paused at script stop carried no callFrameId.'),
      )
      return
    }
    void cdp
      .request('Debugger.evaluateOnCallFrame', {
        callFrameId: frameId,
        expression: 'label',
        returnByValue: true,
      })
      .then((res) => {
        evaluatedFlag = res.result.value
        resolveHit()
      }, rejectHit)
  })
  await cdp.request('Debugger.enable', undefined)
  await cdp.request('Runtime.enable', undefined)
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  await waitBounded(hitEntry, 'initial Debugger.paused entry stop')
  await cdp.request('Debugger.setBreakpointByUrl', {
    lineNumber: 1,
    url: pathToFileURL(entryPath).href,
  })
  await cdp.request('Debugger.resume', {})
  await waitBounded(
    hitStop,
    'Debugger.paused breakpoint stop and label evaluation',
  )
  await cdp.request('Debugger.resume', {})
  cdp.close()
  const exit = await proc.waitForExit(10_000)

  // Assert
  assert.equal(pausedLine, 2)
  assert.equal(evaluatedFlag, '--fast')
  assert.equal(exit?.exitCode, 0)
  assert.ok(proc.output().includes('ts-length 6'))
})
