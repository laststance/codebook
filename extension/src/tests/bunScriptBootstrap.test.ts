import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { build as esbuild } from 'esbuild'

import { BUN_SCRIPT_BOOTSTRAP } from '../bunScriptBootstrapPath'
import {
  BUN_SCRIPT_HOLD_TOKEN_VARIABLE,
  bunScriptHoldGlobalName,
  bunScriptHoldReachedExpression,
  bunScriptHoldReleaseExpression,
} from '../runtimeSupport/bunScriptHold'
import { Cdp } from '../runtimeSupport/cdp'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { launchNodeServer } from '../utils/launchNodeServer'
import { resolveBunScriptRuntime } from '../utils/resolveBunRuntime'

import { removeTestFolder } from './utils/removeTestFolder'

const BUN_CASE_TIMEOUT_MS = 60_000
const BUN_STEP_TIMEOUT_MS = 20_000

async function requireRealBunForTest() {
  return await resolveBunScriptRuntime()
}

/** Runs one end-to-end real-Bun bootstrap verification against either compiled `dist/bunScriptBootstrap.mjs` or an isolated esbuild ESM bundle outside the checkout. */
async function verifyBootstrapArtifactUnderRealBun(
  context: test.TestContext,
  bootstrapPath: string,
): Promise<void> {
  const bun = await requireRealBunForTest()
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-script-real-')),
  )
  context.after(() => removeTestFolder(directory))

  const entryPath = join(directory, 'entry.ts')
  const helperPath = join(directory, 'helper.ts')
  const workerPath = join(directory, 'worker.ts')

  await writeFile(
    helperPath,
    [
      "import { url } from 'node:inspector'",
      "process.on('message', () => {",
      '  process.send?.({',
      `    tokenPresent: process.env.${BUN_SCRIPT_HOLD_TOKEN_VARIABLE} !== undefined,`,
      '    inspectorOpen: Boolean(url()),',
      '  })',
      '  process.exit(0)',
      '})',
      '',
    ].join('\n'),
  )
  await writeFile(
    workerPath,
    [
      "import { url } from 'node:inspector'",
      'postMessage({ ok: true, inspectorOpen: Boolean(url()) })',
      '',
    ].join('\n'),
  )
  await writeFile(
    entryPath,
    [
      "import { fork } from 'node:child_process'",
      "import { join } from 'node:path'",
      'const child = fork(join(import.meta.dir, "helper.ts"))',
      'const childReply = await new Promise((resolve) => {',
      '  child.once("message", resolve)',
      '  child.send("ping")',
      '})',
      'const worker = new Worker(join(import.meta.dir, "worker.ts"))',
      'const workerReply = await new Promise((resolve) => {',
      '  worker.onmessage = (event) => resolve(event.data)',
      '})',
      'worker.terminate()',
      'const execArgvHasBootstrap = process.execArgv.some((arg) => arg.includes("bunScriptBootstrap"))',
      'console.log("OBSERVED:" + JSON.stringify({',
      '  isMain: import.meta.main,',
      '  argv: process.argv.slice(2),',
      `  envTokenPresent: process.env.${BUN_SCRIPT_HOLD_TOKEN_VARIABLE} !== undefined,`,
      '  execArgvHasBootstrap,',
      '  childReply,',
      '  workerReply,',
      '}))',
      '',
    ].join('\n'),
  )

  const holdToken = randomBytes(16).toString('hex')
  const journalEvents: Array<{ type: string; detail: unknown }> = []
  const outputEvents: Array<{ channel: string; text: string }> = []
  const rawScriptArgs = [
    '--help',
    '-e',
    'process.exit(99)',
    '--',
    '--preload',
    'evil.js',
  ]

  const launched = await launchNodeServer(
    {
      workspace: directory,
      packageRoot: directory,
      entry: entryPath,
      loader: {
        kind: 'bun',
        executable: bun.executable,
        version: bun.version,
        bootstrap: bootstrapPath,
      },
      node: { executable: process.execPath, version: process.versions.node },
      scriptArgs: rawScriptArgs,
      bunScriptHoldToken: holdToken,
      dropInspectorLines: true,
    },
    (type, detail) => {
      journalEvents.push({ type, detail })
    },
    (event) => {
      outputEvents.push({ channel: event.channel, text: event.text })
    },
  )
  context.after(async () => {
    await launched.close().catch(() => undefined)
  })

  // Inspector endpoint is discovered from raw stderr even while dropInspectorLines hides it from output events.
  const endpoint = await launched.inspectorEndpoint(
    AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
  )
  assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:\d+\//)

  const cdp = await Cdp.connect(endpoint, () => undefined)
  context.after(() => cdp.close())

  // Mirror js-debug attach: release Bun's `inspector.waitForDebugger()` so the ESM bootstrap advances into `await preEntryGate`.
  await cdp.requestQuietly('Runtime.enable', undefined)
  await cdp.requestQuietly('Runtime.runIfWaitingForDebugger', undefined)

  // Wait until the ESM bootstrap's top-level await installed the hold global.
  await waitUntil(
    async () => {
      const answer = await cdp.requestQuietly('Runtime.evaluate', {
        expression: bunScriptHoldReachedExpression(holdToken),
        returnByValue: true,
      })
      return answer.result.value === true ? true : undefined
    },
    'Bun script pre-entry hold reached',
    BUN_STEP_TIMEOUT_MS,
    AbortSignal.timeout(BUN_STEP_TIMEOUT_MS),
  )

  // Before release, `<entry>` must NOT have parsed or printed anything.
  assert.equal(launched.output().includes('OBSERVED:'), false)

  // Atomic cwd mismatch must refuse without releasing the hold.
  const mismatch = await cdp.requestQuietly('Runtime.evaluate', {
    expression: bunScriptHoldReleaseExpression(holdToken, '/wrong-working-dir'),
    returnByValue: true,
  })
  assert.equal(typeof mismatch.result.value, 'string')
  assert.equal(launched.output().includes('OBSERVED:'), false)

  // Matching cwd releases the hold once and deletes the global; second call returns false.
  const actualCwd = await cdp.requestQuietly('Runtime.evaluate', {
    expression: 'process.cwd()',
    returnByValue: true,
  })
  const firstRelease = await cdp.requestQuietly('Runtime.evaluate', {
    expression: bunScriptHoldReleaseExpression(
      holdToken,
      String(actualCwd.result.value),
    ),
    returnByValue: true,
  })
  assert.equal(firstRelease.result.value, true)

  const secondRelease = await cdp.requestQuietly('Runtime.evaluate', {
    expression: `globalThis[${JSON.stringify(bunScriptHoldGlobalName(holdToken))}] === undefined`,
    returnByValue: true,
  })
  assert.equal(secondRelease.result.value, true)

  const exit = await launched.whenExited()
  assert.equal(exit.exitCode, 0)

  // Inspect observed script output.
  const combinedOutput = outputEvents.map((event) => event.text).join('')
  assert.equal(
    combinedOutput.includes('Debugger listening on'),
    false,
    'inspector banner must be filtered from output events',
  )
  assert.equal(combinedOutput.includes(holdToken), false)
  assert.equal(combinedOutput.includes(bootstrapPath), false)

  const line = combinedOutput
    .split('\n')
    .find((entry) => entry.startsWith('OBSERVED:'))
  assert.ok(line, `expected OBSERVED line in output: ${combinedOutput}`)
  const observed = JSON.parse(line.slice('OBSERVED:'.length)) as {
    isMain: boolean
    argv: string[]
    envTokenPresent: boolean
    execArgvHasBootstrap: boolean
    childReply: { tokenPresent: boolean; inspectorOpen: boolean }
    workerReply: { ok: boolean; inspectorOpen: boolean }
  }
  assert.equal(observed.isMain, true)
  assert.deepEqual(observed.argv, rawScriptArgs)
  assert.equal(observed.envTokenPresent, false)
  assert.equal(observed.execArgvHasBootstrap, false)
  assert.deepEqual(observed.childReply, {
    tokenPresent: false,
    inspectorOpen: false,
  })
  assert.deepEqual(observed.workerReply, { ok: true, inspectorOpen: false })

  // Journaled start event must not list the private hold token variable or raw script args.
  const started = journalEvents.find(
    (event) => event.type === 'node-server.started',
  )?.detail as {
    inheritedVariables?: string[]
    scriptArgCount?: number
  }
  assert.equal(
    started?.inheritedVariables?.includes(BUN_SCRIPT_HOLD_TOKEN_VARIABLE),
    false,
  )
  assert.equal(started?.scriptArgCount, rawScriptArgs.length)
  assert.equal(JSON.stringify(started).includes('evil.js'), false)
  assert.equal(JSON.stringify(started).includes(holdToken), false)
}

// Value: protects=[P1] real Bun 1.5.0 running compiled dist/bunScriptBootstrap.mjs holds entry unparsed via top-level await, strips env token before inspector, checks cwd atomically on single-use release, strips preload execArgv, protects forked child/Worker, filters inspector banners, and passes verbatim scriptArgs with import.meta.main === true; fails_when=entry runs before release, cwd mismatch releases, env token or inspector banner leaks, or forked child opens second inspector; seam=real Bun 1.5.0 + launchNodeServer + Cdp; no_claim=js-debug DAP UI
test(
  'real Bun executes compiled dist/bunScriptBootstrap.mjs with top-level await hold, atomic cwd release, child/Worker guards, and verbatim args',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (context) => {
    await verifyBootstrapArtifactUnderRealBun(context, BUN_SCRIPT_BOOTSTRAP)
  },
)

// Value: protects=[P1] real Bun 1.5.0 executing an esbuild-packaged standalone ESM dist/bunScriptBootstrap.mjs outside the checkout (matching buildPackage.mjs); fails_when=bundled ESM output breaks top-level await or built-in imports outside the repository; seam=esbuild ESM bundle -> real Bun 1.5.0; no_claim=VSIX zip packaging (package.test.mjs covers that)
test(
  'real Bun executes a standalone esbuild-packaged ESM bunScriptBootstrap.mjs outside the checkout',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange — bundle identically to extension/scripts/utils/buildPackage.mjs into an isolated temp folder outside the repo.
    const bundleDir = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-script-packaged-')),
    )
    context.after(() => removeTestFolder(bundleDir))
    const packagedBootstrap = join(bundleDir, 'bunScriptBootstrap.mjs')
    await esbuild({
      entryPoints: [BUN_SCRIPT_BOOTSTRAP],
      outfile: packagedBootstrap,
      bundle: true,
      platform: 'node',
      target: 'node24',
      format: 'esm',
      logLevel: 'silent',
    })

    // Act / Assert
    await verifyBootstrapArtifactUnderRealBun(context, packagedBootstrap)
  },
)
