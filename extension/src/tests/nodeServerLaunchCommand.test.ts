import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import {
  journaledLaunchOf,
  launchCommandOf,
} from '../utils/nodeServerLaunchCommand'

import { removeTestFolder } from './utils/removeTestFolder'

/** The fields every launch below shares: the repository, its package folder, the entry and the external Node. */
const SHARED = {
  workspace: '/repo',
  packageRoot: '/repo/apps/api',
  entry: '/repo/apps/api/src/index.ts',
  node: { executable: '/usr/local/bin/node', version: '24.22.1' },
}

// Value: protects=a Bun launch runs the learner's Bun with Codebook's inspector bootstrap preloaded and no Node inspector flag; fails_when=the launch runs node, passes --inspect-brk to Bun (Bun's flag speaks the WebKit protocol the debugger cannot use), or drops the bootstrap; seam=the pure command builder; no_claim=that Bun accepts the command (the real-Bun launch test runs it)
test('a Bun launch runs the learner Bun with the inspector bootstrap preloaded before the entry', () => {
  // Arrange
  const launch = {
    ...SHARED,
    loader: {
      kind: 'bun',
      executable: '/Users/learner/.bun/bin/bun',
      version: '1.4.5',
      bootstrap: '/extension/dist/bunInspectorBootstrap.js',
    },
  } as const
  // Act
  const command = launchCommandOf(launch)
  // Assert
  assert.deepEqual(command, {
    program: '/Users/learner/.bun/bin/bun',
    args: [
      '--no-install',
      '--preload',
      '/extension/dist/bunInspectorBootstrap.js',
      '/repo/apps/api/src/index.ts',
    ],
  })
})

// Value: protects=node and tsx launches keep their exact command when Bun support is added; fails_when=the tsx loader or the inspector flag moves or disappears; seam=the pure command builder; no_claim=node's own flag handling
test('node and tsx launches keep node --inspect-brk with the tsx loader first', () => {
  // Arrange
  const tsxLaunch = {
    ...SHARED,
    loader: {
      kind: 'tsx',
      path: '/repo/node_modules/tsx/dist/loader.mjs',
      url: 'file:///repo/node_modules/tsx/dist/loader.mjs',
    },
  } as const
  // Act
  const command = launchCommandOf(tsxLaunch)
  // Assert
  assert.deepEqual(command, {
    program: '/usr/local/bin/node',
    args: [
      '--inspect-brk=127.0.0.1:0',
      '--require',
      join(__dirname, '..', 'runtimeSupport', 'baselineTierOff.js'),
      '--import',
      'file:///repo/node_modules/tsx/dist/loader.mjs',
      '/repo/apps/api/src/index.ts',
    ],
  })
})

// Value: protects=every node or tsx launch (a Node server run, a Node script run, an app's own API server) requires the baseline switch first, so a declared stop inside a callback pauses (Cycle 0168, Issue 423), and the start journal names it by its role; fails_when=the switch is missing (the stop is skipped as in Cycle 0167), comes after the repository's own loader, is passed with --import again (a plain CommonJS entry then starts through Node's asynchronous ESM start), or its private path reaches the journal; seam=the pure command builder; no_claim=that the switch makes the runtime pause (baselineTierBreakpoint.test.ts runs real Node for that)
test('a node launch requires the baseline switch first and the journal names it by its role', () => {
  // Arrange
  const nodeLaunch = { ...SHARED, loader: { kind: 'node' } } as const
  // Act
  const command = launchCommandOf(nodeLaunch)
  const journaled = journaledLaunchOf(nodeLaunch)
  // Assert
  assert.deepEqual(command.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    join(__dirname, '..', 'runtimeSupport', 'baselineTierOff.js'),
    '/repo/apps/api/src/index.ts',
  ])
  assert.deepEqual(journaled.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    '<baseline-tier-off>',
    '<workspace>/apps/api/src/index.ts',
  ])
})

// Value: protects=a node-server launch with Codebook's request-context preload imports it before the repository's tsx loader, so the loader and the server's code already run with it, and the start journal names the preload by its role, never by its path in the extension's folder; fails_when=the preload is missing, comes after the tsx loader, or its absolute path reaches the journal; why_new=Issue 388 task 1 (O1 step 2); seam=the pure command and journal builders; no_claim=that node loads the preload (the real-process tests run it)
test('a launch with the request-context preload imports it before the tsx loader and journals it by role', () => {
  // Arrange
  const launch = {
    ...SHARED,
    loader: {
      kind: 'tsx',
      path: '/repo/node_modules/tsx/dist/loader.mjs',
      url: 'file:///repo/node_modules/tsx/dist/loader.mjs',
    },
    requestContextPreload:
      'file:///opt/editor/extensions/laststance.codebook/dist/nodeRequestContext.js',
  } as const
  // Act
  const command = launchCommandOf(launch)
  const journaled = journaledLaunchOf(launch)
  // Assert
  assert.deepEqual(command.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    join(__dirname, '..', 'runtimeSupport', 'baselineTierOff.js'),
    '--import',
    'file:///opt/editor/extensions/laststance.codebook/dist/nodeRequestContext.js',
    '--import',
    'file:///repo/node_modules/tsx/dist/loader.mjs',
    '/repo/apps/api/src/index.ts',
  ])
  assert.deepEqual(journaled.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    '<baseline-tier-off>',
    '--import',
    '<request-context-preload>',
    '--import',
    '<workspace>/node_modules/tsx/dist/loader.mjs',
    '<workspace>/apps/api/src/index.ts',
  ])
})

// Value: protects=the start journal of a Bun launch names the loader and Bun's release and keeps every path private (workspace placeholder, the bootstrap by role); fails_when=an absolute home or extension path reaches the journal, or the Bun release is missing; seam=the pure journal builder; no_claim=the journal writer
test('the start journal of a Bun launch names bun, its release and only workspace-relative paths', () => {
  // Arrange
  const launch = {
    ...SHARED,
    loader: {
      kind: 'bun',
      executable: '/Users/learner/.bun/bin/bun',
      version: '1.4.5',
      bootstrap:
        '/Users/learner/.vscode/extensions/laststance.codebook/dist/bunInspectorBootstrap.js',
    },
  } as const
  // Act
  const journaled = journaledLaunchOf(launch)
  // Assert
  assert.deepEqual(journaled, {
    args: [
      '--no-install',
      '--preload',
      '<inspector-bootstrap>',
      '<workspace>/apps/api/src/index.ts',
    ],
    cwd: '<workspace>/apps/api',
    loader: 'bun',
    bunVersion: '1.4.5',
  })
})

// protects=scriptArgs are appended verbatim AFTER the verified entry in launchCommandOf and omitted completely from journaledLaunchOf (which keeps scriptArgCount only); fails_when=any script arg precedes the entry (enabling Node option injection) or any raw arg leaks into journaledLaunchOf; no_claim=Node's own argv parsing (nodeScriptNativeTsProcess.test.ts runs real Node 24)
test('scriptArgs follow the verified entry verbatim in launchCommandOf and are omitted from journaledLaunchOf', () => {
  // Arrange
  const scriptArgs = [
    '--inspect',
    '--preload',
    'evil.js',
    '',
    'a b',
    '-r',
    'arg-sentinel-5501',
  ]
  const launch = {
    ...SHARED,
    entry: '/repo/apps/api/scripts/soak.mts',
    loader: { kind: 'node' as const },
    libraryArguments: ['--import', 'file:///tmp/codebook-lib/hook.mjs'],
    scriptArgs,
  }

  // Act
  const command = launchCommandOf(launch)
  const journaled = journaledLaunchOf(launch)
  const serializedJournal = JSON.stringify(journaled)

  // Assert
  assert.deepEqual(command.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    join(__dirname, '..', 'runtimeSupport', 'baselineTierOff.js'),
    '--import',
    'file:///tmp/codebook-lib/hook.mjs',
    '/repo/apps/api/scripts/soak.mts',
    '--inspect',
    '--preload',
    'evil.js',
    '',
    'a b',
    '-r',
    'arg-sentinel-5501',
  ])
  assert.deepEqual(journaled, {
    args: [
      '--inspect-brk=127.0.0.1:0',
      '--require',
      '<baseline-tier-off>',
      '--import',
      '<library-hook>',
      '<workspace>/apps/api/scripts/soak.mts',
    ],
    scriptArgCount: 7,
    cwd: '<workspace>/apps/api',
    loader: 'node',
    nodeVersion: '24.22.1',
  })
  assert.equal(serializedJournal.includes('arg-sentinel-5501'), false)
  assert.equal(serializedJournal.includes('evil.js'), false)
  assert.equal(serializedJournal.includes('a b'), false)
})

// Value: protects=a TypeScript server that its project runs through ts-node starts with its entry in ts-node's hands; fails_when=a preload goes by --import, by which Node loads the entry with its own loader and an extensionless import of a neighbour fails; seam=a real Node with a stand-in for ts-node's hook that says what it was asked for; no_claim=what the real ts-node compiles (tools/drive and the native row)
test('a ts-node launch hands the entry to the hook, with the preload before it', async (t) => {
  // Arrange
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-ts-node-')),
  )
  t.after(() => removeTestFolder(folder))
  const hook = join(folder, 'hook.js')
  const preload = join(folder, 'preload.js')
  const entry = join(folder, 'index.ts')
  await writeFile(preload, "console.log('preload')\n")
  await writeFile(
    hook,
    "require.extensions['.ts'] = (module, file) => module._compile(\"console.log('through the hook')\", file)\n",
  )
  await writeFile(entry, "import './neighbour'\n")
  const launch = {
    workspace: folder,
    packageRoot: folder,
    entry,
    node: { executable: process.execPath, version: process.versions.node },
    loader: { kind: 'ts-node', path: hook },
    requestContextPreload: pathToFileURL(preload).href,
  } as const
  // Act
  const { program, args } = launchCommandOf(launch)
  const journal = journaledLaunchOf(launch)
  const { stdout } = await promisify(execFile)(
    program,
    // Without the wait for a debugger that the launch begins with.
    args.slice(1),
  )
  // Assert
  assert.equal(stdout, 'preload\nthrough the hook\n')
  assert.deepEqual(journal.args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    '<baseline-tier-off>',
    '--require',
    '<request-context-preload>',
    '--require',
    '<workspace>/hook.js',
    '<workspace>/index.ts',
  ])
})
