import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { build as esbuild } from 'esbuild'

import { BUN_INSPECTOR_BOOTSTRAP } from '../bunInspectorBootstrapPath'
import { BUN_SCRIPT_BOOTSTRAP } from '../bunScriptBootstrapPath'
import {
  BUN_SCRIPT_BOOTSTRAP_FILE_NAME,
  BUN_SCRIPT_HOLD_TOKEN_VARIABLE,
  BUN_SCRIPT_PARENT_PID_VARIABLE,
  bunScriptHoldGlobalName,
  bunScriptHoldReachedExpression,
  bunScriptHoldReleaseExpression,
  classifyBootstrapCallerPid,
  isPermissionDeniedError,
  stripPreloadEntriesFromExecArgv,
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
      `    parentPidPresent: process.env.${BUN_SCRIPT_PARENT_PID_VARIABLE} !== undefined,`,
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
      "import { fork } from 'node:child_process'",
      "import { url } from 'node:inspector'",
      "import { basename, join } from 'node:path'",
      '// Exercise Bun 1.5.0 Web Worker forking a child while inheriting original C++ execArgv/environ: child must NOT open an inspector or hang on the hold.',
      'const workerChild = fork(join(import.meta.dir, "helper.ts"))',
      'const workerChildReply = await new Promise((resolve) => {',
      '  workerChild.once("message", resolve)',
      '  workerChild.send("ping")',
      '})',
      'postMessage({ ok: true, inspectorOpen: Boolean(url()), workerChildReply })',
      '',
    ].join('\n'),
  )
  await writeFile(
    entryPath,
    [
      "import { fork } from 'node:child_process'",
      "import { basename, join } from 'node:path'",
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

  // Track Debugger.scriptParsed from before hold release so we prove `<entry>` is unparsed before release and parsed only after release.
  const parsedScriptUrls: string[] = []
  cdp.on('Debugger.scriptParsed', (event) => {
    if (event.url) parsedScriptUrls.push(event.url)
  })

  // Mirror js-debug attach: Debugger.enable + Runtime.enable + Runtime.runIfWaitingForDebugger succeed cleanly while top-level await keeps <entry> unparsed.
  await cdp.requestQuietly('Debugger.enable', undefined)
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

  // Before release, `<entry>` must NOT have parsed (verified via CDP scriptParsed) or printed anything.
  assert.equal(
    parsedScriptUrls.some((url) => url.endsWith('/entry.ts')),
    false,
    `entry.ts must not be parsed before hold release: ${JSON.stringify(parsedScriptUrls)}`,
  )
  assert.equal(launched.output().includes('OBSERVED:'), false)

  // Atomic cwd mismatch must refuse without releasing the hold.
  const mismatch = await cdp.requestQuietly('Runtime.evaluate', {
    expression: bunScriptHoldReleaseExpression(holdToken, '/wrong-working-dir'),
    returnByValue: true,
  })
  assert.equal(typeof mismatch.result.value, 'string')
  assert.equal(
    parsedScriptUrls.some((url) => url.endsWith('/entry.ts')),
    false,
  )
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
    expression: bunScriptHoldReleaseExpression(
      holdToken,
      String(actualCwd.result.value),
    ),
    returnByValue: true,
  })
  assert.equal(secondRelease.result.value, false)

  const globalRemoved = await cdp.requestQuietly('Runtime.evaluate', {
    expression: `globalThis[${JSON.stringify(bunScriptHoldGlobalName(holdToken))}] === undefined`,
    returnByValue: true,
  })
  assert.equal(globalRemoved.result.value, true)

  const exit = await launched.whenExited()
  assert.equal(exit.exitCode, 0)
  // After release, Debugger.scriptParsed must have received `<entry>`, ruling out silent event drops.
  assert.equal(
    parsedScriptUrls.some((url) => url.endsWith('/entry.ts')),
    true,
    `expected Debugger.scriptParsed for entry.ts after hold release: ${JSON.stringify(parsedScriptUrls)}`,
  )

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
    childReply: {
      tokenPresent: boolean
      parentPidPresent: boolean
      inspectorOpen: boolean
    }
    workerReply: {
      ok: boolean
      inspectorOpen: boolean
      workerChildReply: {
        tokenPresent: boolean
        parentPidPresent: boolean
        inspectorOpen: boolean
      }
    }
  }
  assert.equal(observed.isMain, true)
  assert.deepEqual(observed.argv, rawScriptArgs)
  assert.equal(observed.envTokenPresent, false)
  assert.equal(observed.execArgvHasBootstrap, false)
  assert.deepEqual(observed.childReply, {
    tokenPresent: false,
    parentPidPresent: false,
    inspectorOpen: false,
  })
  assert.deepEqual(observed.workerReply, {
    ok: true,
    inspectorOpen: false,
    workerChildReply: {
      tokenPresent: false,
      parentPidPresent: false,
      inspectorOpen: false,
    },
  })

  // Journaled start event must not list the private hold token or parent-pid variables or raw script args.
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
  assert.equal(
    started?.inheritedVariables?.includes(BUN_SCRIPT_PARENT_PID_VARIABLE),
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

// Value: protects=[P1]/[P2] real Bun 1.5.0 executing an esbuild-packaged standalone ESM dist/bunScriptBootstrap.mjs outside the checkout (matching buildPackage.mjs target node20.19) uses pure static ESM imports with zero CommonJS __require shims; fails_when=bundled ESM emits Dynamic require shims or breaks top-level await outside the repository; seam=esbuild ESM bundle -> real Bun 1.5.0; no_claim=VSIX zip packaging (package.test.mjs covers that)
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
      target: 'node20.19',
      format: 'esm',
      logLevel: 'silent',
    })
    const bundledSource = await readFile(packagedBootstrap, 'utf8')
    assert.equal(bundledSource.includes('Dynamic require of'), false)
    assert.match(
      bundledSource,
      /import\s+\*\s+as\s+\w+\s+from\s+["']node:inspector["']/,
    )

    // Act / Assert
    await verifyBootstrapArtifactUnderRealBun(context, packagedBootstrap)
  },
)

// Value: protects=[P1] bunScriptBootstrap.mjs fails closed immediately (exit 1, zero entry execution) when CODEBOOK_BUN_SCRIPT_HOLD is absent or malformed, and launchNodeServer refuses invalid token/loader combinations before spawn; fails_when=missing hold token executes <entry> unheld or non-Bun launch inherits hold token; seam=real Bun 1.5.0 + launchNodeServer; no_claim=js-debug
test(
  'bunScriptBootstrap fails closed when hold token is missing and launchNodeServer refuses invalid token combinations',
  { timeout: BUN_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const bun = await requireRealBunForTest()
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-script-failclosed-')),
    )
    context.after(() => removeTestFolder(directory))
    const entryPath = join(directory, 'entry.ts')
    await writeFile(entryPath, 'console.log("UNHELD_RAN")\n')

    // Act — run real Bun with bunScriptBootstrap.mjs without CODEBOOK_BUN_SCRIPT_HOLD
    const missingTokenError = await promisify(execFile)(
      bun.executable,
      ['--no-install', '--preload', BUN_SCRIPT_BOOTSTRAP, entryPath],
      { cwd: directory, timeout: BUN_STEP_TIMEOUT_MS },
    ).catch((error: unknown) => error)

    // Assert — fail closed with exit 1 and never execute <entry>
    assert.ok(missingTokenError instanceof Error)
    assert.equal(
      (missingTokenError as { code?: unknown }).code,
      1,
      'missing hold token must exit 1',
    )
    assert.equal(
      String((missingTokenError as { stdout?: unknown }).stdout ?? '').includes(
        'UNHELD_RAN',
      ),
      false,
    )

    // Act — orphaned initial launch (launching extension host exited before preload ran, so expected parent PID is dead) must exit 1 without running `<entry>`.
    const orphanMarker = join(directory, 'orphan-ran.txt')
    await writeFile(
      entryPath,
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(orphanMarker)}, 'RAN')\nconsole.log('UNHELD_RAN')\n`,
    )
    const deadParent = spawn(process.execPath, ['-e', 'process.exit(0)'], {
      cwd: directory,
      stdio: 'ignore',
    })
    const deadParentPid = deadParent.pid
    assert.ok(typeof deadParentPid === 'number' && deadParentPid > 1)
    await new Promise<void>((resolve, reject) => {
      deadParent.once('exit', () => resolve())
      deadParent.once('error', reject)
    })
    const orphanHoldId = randomBytes(16).toString('hex')
    const orphanedBun = spawn(
      bun.executable,
      ['--no-install', '--preload', BUN_SCRIPT_BOOTSTRAP, entryPath],
      {
        cwd: directory,
        stdio: 'ignore',
        env: {
          ...process.env,
          [BUN_SCRIPT_HOLD_TOKEN_VARIABLE]: orphanHoldId,
          [BUN_SCRIPT_PARENT_PID_VARIABLE]: String(deadParentPid),
        },
      },
    )
    const orphanExit = new Promise<{
      code: number | null
      signal: NodeJS.Signals | null
    }>((resolve, reject) => {
      orphanedBun.once('exit', (code, signal) => resolve({ code, signal }))
      orphanedBun.once('error', reject)
    })
    let orphanResult:
      { code: number | null; signal: NodeJS.Signals | null } | undefined
    let cancelOrphanTimeout: NodeJS.Timeout | undefined
    try {
      orphanResult = await Promise.race([
        orphanExit,
        new Promise<never>((_, reject) => {
          cancelOrphanTimeout = setTimeout(
            () => reject(new Error('orphaned Bun did not exit in time')),
            BUN_STEP_TIMEOUT_MS,
          )
        }),
      ])
    } finally {
      if (cancelOrphanTimeout) clearTimeout(cancelOrphanTimeout)
      if (orphanedBun.exitCode === null && orphanedBun.signalCode === null) {
        orphanedBun.kill('SIGKILL')
        await orphanExit.catch(() => undefined)
      }
    }
    assert.equal(orphanResult.code, 1)
    assert.equal(orphanResult.signal, null)
    const markerExists = await readFile(orphanMarker, 'utf8')
      .then(() => true)
      .catch(() => false)
    assert.equal(
      markerExists,
      false,
      'orphaned Bun launch whose parent exited must fail closed without executing entry',
    )

    // Restore simple entry for malformed-token checks below.
    await writeFile(entryPath, 'console.log("UNHELD_RAN")\n')

    // Act — run real Bun with bunScriptBootstrap.mjs with malformed tokens (short and uppercase hex)
    for (const malformedToken of ['short', 'A'.repeat(32)]) {
      const malformedError = await promisify(execFile)(
        bun.executable,
        ['--no-install', '--preload', BUN_SCRIPT_BOOTSTRAP, entryPath],
        {
          cwd: directory,
          timeout: BUN_STEP_TIMEOUT_MS,
          env: {
            ...process.env,
            [BUN_SCRIPT_HOLD_TOKEN_VARIABLE]: malformedToken,
          },
        },
      ).catch((error: unknown) => error)
      assert.ok(malformedError instanceof Error)
      assert.equal((malformedError as { code?: unknown }).code, 1)
      assert.equal(
        String((malformedError as { stdout?: unknown }).stdout ?? '').includes(
          'UNHELD_RAN',
        ),
        false,
      )
    }

    // launchNodeServer rejects Bun script bootstrap without token, non-Bun launch with token, and Bun inspector bootstrap with token
    await assert.rejects(
      launchNodeServer(
        {
          workspace: directory,
          packageRoot: directory,
          entry: entryPath,
          loader: {
            kind: 'bun',
            executable: bun.executable,
            version: bun.version,
            bootstrap: BUN_INSPECTOR_BOOTSTRAP,
          },
          node: {
            executable: process.execPath,
            version: process.versions.node,
          },
          bunScriptHoldToken: randomBytes(16).toString('hex'),
        },
        () => undefined,
      ),
      /valid only for Bun script bootstrap launches/,
    )
    await assert.rejects(
      launchNodeServer(
        {
          workspace: directory,
          packageRoot: directory,
          entry: entryPath,
          loader: {
            kind: 'bun',
            executable: bun.executable,
            version: bun.version,
            bootstrap: BUN_SCRIPT_BOOTSTRAP,
          },
          node: {
            executable: process.execPath,
            version: process.versions.node,
          },
        },
        () => undefined,
      ),
      /requires a valid hold token/,
    )
    await assert.rejects(
      launchNodeServer(
        {
          workspace: directory,
          packageRoot: directory,
          entry: entryPath,
          loader: { kind: 'node' },
          node: {
            executable: process.execPath,
            version: process.versions.node,
          },
          bunScriptHoldToken: randomBytes(16).toString('hex'),
        },
        () => undefined,
      ),
      /valid only for Bun script bootstrap launches/,
    )
  },
)

// Value: protects=Bun script bootstrap execArgv sanitization, caller PID classification (direct launch vs Web Worker grandchild vs orphaned launch), and EPERM liveness check across every branch under Node coverage; fails_when=inline or space-separated preload flags survive, unrelated flags are dropped, orphaned/malformed parent PIDs are treated as descendants, or EPERM/ESRCH errors are misclassified; seam=bunScriptHold pure helpers; no_claim=Bun process spawning (covered by real-Bun tests above)
test('bunScriptHold sanitizes bootstrap execArgv entries and classifies direct, descendant, and orphaned callers', () => {
  // Arrange
  const argv = [
    '--smol',
    '--preload',
    '/ext/dist/bunScriptBootstrap.mjs',
    '--preload=/other/dir/bunScriptBootstrap.mjs',
    '-r',
    '/ext/dist/bunScriptBootstrap.mjs',
    '--import=/ext/dist/otherPreload.mjs',
    '--require',
    '/ext/dist/userPreload.js',
    '--preload',
  ]

  // Act
  stripPreloadEntriesFromExecArgv(
    argv,
    BUN_SCRIPT_BOOTSTRAP_FILE_NAME,
    basename,
  )

  // Assert
  assert.deepEqual(argv, [
    '--smol',
    '--import=/ext/dist/otherPreload.mjs',
    '--require',
    '/ext/dist/userPreload.js',
    '--preload',
  ])
  assert.equal(
    classifyBootstrapCallerPid(undefined, 42, () => false),
    'launch',
  )
  assert.equal(
    classifyBootstrapCallerPid('42', 42, () => false),
    'launch',
  )
  assert.equal(
    classifyBootstrapCallerPid('42', 99, () => true),
    'descendant',
  )
  assert.equal(
    classifyBootstrapCallerPid('42', 1, () => true),
    'orphaned',
  )
  assert.equal(
    classifyBootstrapCallerPid('42', 99, () => false),
    'orphaned',
  )
  assert.equal(
    classifyBootstrapCallerPid('0', 42, () => true),
    'orphaned',
  )
  assert.equal(
    classifyBootstrapCallerPid('abc', 42, () => true),
    'orphaned',
  )
  assert.equal(
    classifyBootstrapCallerPid('99999999999999999999', 42, () => true),
    'orphaned',
  )
  assert.equal(isPermissionDeniedError({ code: 'EPERM' }), true)
  assert.equal(isPermissionDeniedError({ code: 'ESRCH' }), false)
  assert.equal(isPermissionDeniedError(null), false)
  assert.equal(isPermissionDeniedError('EPERM'), false)
})
