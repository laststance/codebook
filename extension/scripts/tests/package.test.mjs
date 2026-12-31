import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspect } from 'node:util'

import { ZipFile } from 'yazl'

import {
  EXPLAINER_MODULES,
  EXPLAINER_REFERENCES,
} from '../../skills/codebook/explainer-families.mjs'
import { buildPackage } from '../utils/buildPackage.mjs'
import { loadBuiltExtension } from '../utils/loadBuiltExtension.mjs'
import {
  COMPILED_DIRECTORIES,
  PACKAGE_COMMAND_TIMEOUT_MS,
} from '../utils/packageConstants.mjs'
import { readVsixEntries } from '../utils/readVsixEntries.mjs'
import { runPackageCommand } from '../utils/runPackageCommand.mjs'
import { verifyPackageContent } from '../utils/verifyPackageContent.mjs'
import { writeProgressWhileRunning } from '../utils/writeProgressWhileRunning.mjs'

const repository = fileURLToPath(new URL('../../../', import.meta.url))
let directory, artifact, original, receipt
before(
  async () => {
    directory = await mkdtemp(join(tmpdir(), 'codebook VSIX $() `literal` '))
    artifact = join(directory, 'installed codebook.vsix')
    // These absent-source compiler leftovers must be deleted, including declarations that could hide build errors.
    for (const path of COMPILED_DIRECTORIES) {
      await mkdir(join(repository, path), { recursive: true })
      await writeFile(
        join(repository, path, 'obsolete-package-probe.js'),
        'throw new Error("stale compiler output");',
      )
      await writeFile(
        join(repository, path, 'obsolete-package-probe.d.ts'),
        'export declare const obsolete: string;',
      )
    }
    // The build runs several commands in turn and prints nothing; the lines keep the pre-gate's silence watch from ending the run.
    receipt = await writeProgressWhileRunning(() =>
      buildPackage(repository, artifact),
    )
    original = await readVsixEntries(artifact)
    // Longer than one command of the build may take, so that its own limit ends it and names it.
  },
  { timeout: 2 * PACKAGE_COMMAND_TIMEOUT_MS },
)
after(async () => {
  // Failed builds still retire the exact stale-output probes owned by this suite; later builds recreate compiled outputs normally.
  await Promise.all(
    COMPILED_DIRECTORIES.flatMap((path) =>
      ['js', 'd.ts'].map((extension) =>
        rm(join(repository, path, `obsolete-package-probe.${extension}`), {
          force: true,
        }),
      ),
    ),
  )
  if (directory) await rm(directory, { recursive: true, force: true })
})

/** Creates real ZIP mutations so archive rejection tests exercise parsing and content verification together. @example await writeArchive(entries, 'missing-icon') */
async function writeArchive(entries, name, options = {}) {
  const output = join(directory, `${name}.vsix`),
    archive = new ZipFile()
  for (const [path, content] of entries)
    archive.addBuffer(content, path, options[path])
  archive.end()
  await pipeline(archive.outputStream, createWriteStream(output))
  return output
}

/** Keeps declared hashes consistent when a test targets a semantic contract rather than accidental corruption. @example replaceFile(entries, 'package.json', Buffer.from('{}')) */
function replaceFile(entries, path, content) {
  entries.set(`extension/${path}`, content)
  if (path === 'package-manifest.json') return
  const manifest = JSON.parse(entries.get('extension/package-manifest.json'))
  manifest.files[path] = {
    bytes: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
  }
  entries.set(
    'extension/package-manifest.json',
    Buffer.from(JSON.stringify(manifest)),
  )
}

// Value: protects=the packaged VSIX loading outside the checkout (its extension bundle and Wiki page worker in this process, its node request-context preload and its baseline switch in a fresh Node each, its two Bun bootstraps parsed) with no bundled application, its patch identity and dependency notices, and its bundled skill's SKILL.md and three reference files byte for byte (43 entries); fails_when=the package carries an application fixture, loses its patch identity or its notices, ships a skill file that differs from its source or lacks a reference, needs the checkout to load, or its build no longer loads a preload or parses a bootstrap it ships, or ships no Bun test bootstrap or no baseline switch beside the extension's bundle; why_new=the package contract grew with each release; Cycle 0155 review round (nothing loaded the shipped preload and bootstrap bundles); Cycle 0156 Task 2 (the Bun test bootstrap ships); Cycle 0168 ship fixing cycle 1 (a node or tsx launch requires the shipped baseline switch); Cycle 0169 Task 2 (the skill's references ship); seam=a real package build; no_claim=an installed editor's behavior, or the bootstraps under Bun
test('a real VSIX loads outside the checkout and excludes bundled applications and preserves patch identity and dependency notices', async () => {
  // Arrange / Act
  const checked = await verifyPackageContent(original)
  // Assert
  assert.equal(receipt.isolatedModuleLoad, true)
  assert.equal(receipt.isolatedWikiPageWorker, true)
  assert.equal(receipt.isolatedNodeRequestContextPreload, true)
  assert.equal(receipt.isolatedBaselineTierOffPreload, true)
  assert.equal(receipt.bunInspectorBootstrapParses, true)
  assert.equal(receipt.bunScriptBootstrapParses, true)
  assert.equal(receipt.bunTestBootstrapParses, true)
  assert.equal(receipt.isolatedNodeNativeTestBootstrap, true)
  assert.equal(receipt.isolatedNodeNativeTestReporter, true)
  assert.equal(receipt.isolatedWikiFigure, true)
  assert.equal(checked.extension.version, '0.2.213')
  assert.equal(checked.extension.apiVersion, '1.81')
  assert.equal(checked.entries, 82)
  // The bundled extension resolves the Bun bootstrap beside dist/extension.js; a path with '..' (computed for dist/utils) would leave dist once bundled.
  assert.match(
    original.get('extension/dist/extension.js').toString('utf8'),
    /\(__dirname, "bunInspectorBootstrap\.js"\)/,
  )
  // A `loader: "bun"` `node-script` launch finds its isolated ESM bootstrap beside dist/extension.js, and it ships as its own ESM bundle there.
  assert.match(
    original.get('extension/dist/extension.js').toString('utf8'),
    /\(__dirname, "bunScriptBootstrap\.mjs"\)/,
  )
  assert.ok(original.has('extension/dist/bunScriptBootstrap.mjs'))
  // An `adapter: "bun-test"` launch finds its test bootstrap the same way, beside dist/extension.js, and it ships as its own bundle there.
  assert.match(
    original.get('extension/dist/extension.js').toString('utf8'),
    /\(__dirname, "bunTestBootstrap\.js"\)/,
  )
  assert.ok(original.has('extension/dist/bunTestBootstrap.js'))
  // An `adapter: "node-native"` launch finds its preload and NDJSON reporter beside dist/extension.js, and both ship as their own zero-dep bundles there.
  assert.ok(original.has('extension/dist/nodeNativeTestBootstrap.js'))
  assert.ok(original.has('extension/dist/nodeNativeTestReporter.js'))
  assert.match(
    original.get('extension/dist/extension.js').toString('utf8'),
    /\(__dirname, "nodeNativeTestBootstrap\.js"\)/,
  )
  assert.match(
    original.get('extension/dist/extension.js').toString('utf8'),
    /\(__dirname, "nodeNativeTestReporter\.js"\)/,
  )
  // So are the preloads of a Jest and a Mocha run.
  for (const name of [
    'jestTestBootstrap',
    'mochaTestBootstrap',
    'mochaCommandProbe',
  ])
    assert.ok(original.has(`extension/dist/${name}.js`))
  // The node request-context preload is found the same way, beside dist/extension.js, and ships as its own bundle there.
  assert.match(
    original.get('extension/dist/extension.js').toString('utf8'),
    /\(__dirname, "nodeRequestContext\.js"\)/,
  )
  assert.ok(original.has('extension/dist/nodeRequestContext.js'))
  assert.ok(original.has('extension/dist/servedRequest.js'))
  // Codebook's baseline switch is found the same way, beside dist/extension.js, and ships as its own bundle there.
  assert.match(
    original.get('extension/dist/extension.js').toString('utf8'),
    /\(__dirname, "baselineTierOff\.js"\)/,
  )
  assert.ok(original.has('extension/dist/baselineTierOff.js'))
  assert.equal(receipt.dependencies.length, 19)
  assert.deepEqual(
    original.get('extension/skills/codebook/SKILL.md'),
    await readFile(join(repository, 'extension/skills/codebook/SKILL.md')),
  )
  // The skill's reference files ship beside SKILL.md, byte for byte, where the chat reads them.
  for (const reference of [
    'browser-and-server-runs.md',
    'test-extension-script-runs.md',
    'deepwiki.md',
    'wiki-check.md',
    ...EXPLAINER_REFERENCES,
    'explainer-recorded.md',
  ])
    assert.deepEqual(
      original.get(`extension/skills/codebook/references/${reference}`),
      await readFile(
        join(repository, 'extension/skills/codebook/references', reference),
      ),
      reference,
    )
  assert.deepEqual(
    original.get('extension/skills/codebook/publish-wiki.mjs'),
    await readFile(
      join(repository, 'extension/skills/codebook/publish-wiki.mjs'),
    ),
  )
  assert.deepEqual(
    original.get('extension/skills/codebook/render-wiki.mjs'),
    await readFile(
      join(repository, 'extension/skills/codebook/render-wiki.mjs'),
    ),
  )
  assert.deepEqual(
    original.get('extension/skills/codebook/render-wiki-diagrams.mjs'),
    await readFile(
      join(repository, 'extension/skills/codebook/render-wiki-diagrams.mjs'),
    ),
  )
  assert.deepEqual(
    original.get('extension/skills/codebook/diagram-layout.mjs'),
    await readFile(
      join(repository, 'extension/skills/codebook/diagram-layout.mjs'),
    ),
  )
  for (const module of EXPLAINER_MODULES)
    assert.deepEqual(
      original.get(`extension/skills/codebook/${module}`),
      await readFile(join(repository, 'extension/skills/codebook', module)),
      module,
    )
  assert.deepEqual(
    original.get('extension/skills/codebook/reader-shell.html'),
    await readFile(
      join(repository, 'extension/skills/codebook/reader-shell.html'),
    ),
  )
  assert.ok(
    [...original.keys()].every(
      (path) => !/(?:^|\/)(?:demo|fixtures?|experiments)(?:\/|$)/.test(path),
    ),
  )
  // The node-server tests' HTTP server (src/tests/fixtures/node-server) never ships, under any folder name.
  assert.ok(
    [...original.keys()].every(
      (path) =>
        !path.includes('node-server/server.') &&
        !path.endsWith('fixture-server.json'),
    ),
  )
  for (const path of COMPILED_DIRECTORIES) {
    await assert.rejects(
      lstat(join(repository, path, 'obsolete-package-probe.js')),
      { code: 'ENOENT' },
    )
    await assert.rejects(
      lstat(join(repository, path, 'obsolete-package-probe.d.ts')),
      { code: 'ENOENT' },
    )
  }
  const inventory = JSON.parse(original.get('extension/package-manifest.json'))
  assert.ok(
    inventory.inputs.every(
      (input) => !input.path.includes('obsolete-package-probe'),
    ),
  )
  assert.deepEqual(
    inventory.inputs
      .filter(
        (input) =>
          input.path.startsWith('extension/dist/tests/') ||
          [
            'extension/dist/client.js',
            'extension/dist/nativeRunner.js',
          ].includes(input.path),
      )
      .map((input) => input.path),
    [],
  )
  assert.ok(
    inventory.inputs.some((input) =>
      input.path.startsWith('dependency:@modelcontextprotocol/sdk@1.32.3/'),
    ),
  )
  assert.ok(
    checked.build.sourceHashes.some((input) =>
      input.startsWith(
        'extension/patches/@modelcontextprotocol__sdk@1.32.3.patch:',
      ),
    ),
  )
  assert.deepEqual(
    original.get('extension/src/assets/book.svg'),
    await readFile(join(repository, 'extension/src/assets/book.svg')),
  )
  assert.deepEqual(
    original.get('extension/src/assets/learning.svg'),
    await readFile(join(repository, 'extension/src/assets/learning.svg')),
  )
})

// Value: protects=Devin Desktop's MCP entry, which starts dist/devinMcpBridge.js of the installed VSIX; fails_when=the VSIX lacks the bridge, or the bundled bridge exits without its fixed recovery line when no Codebook instance matches; why_new=Cycle 0143 task 3 (Devin bridge); seam=the real VSIX's bridge file run as a Node process in a temp folder; no_claim=a real Devin Desktop window or a connected instance
test('the packaged Devin bridge exits 1 with the recovery line when no Codebook instance matches', async () => {
  // Arrange
  const bridge = original.get('extension/dist/devinMcpBridge.js')
  assert.ok(bridge, 'The VSIX holds extension/dist/devinMcpBridge.js.')
  const unpacked = await mkdtemp(join(tmpdir(), 'codebook-devin-bridge-')),
    agentDirectory = join(unpacked, 'agent'),
    workspace = join(await realpath(unpacked), 'workspace'),
    bridgePath = join(unpacked, 'devinMcpBridge.js')
  await mkdir(agentDirectory)
  await mkdir(workspace)
  await writeFile(bridgePath, bridge)
  // Act
  const result = await new Promise((resolve) =>
    execFile(
      process.execPath,
      [bridgePath, agentDirectory],
      {
        cwd: workspace,
        env: { PATH: process.env.PATH, WINDSURF_EXT_HOST_PID: '1' },
        timeout: 60_000,
      },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  )
  await rm(unpacked, { recursive: true, force: true })
  // Assert
  assert.equal(result.error?.code, 1)
  assert.equal(
    result.stderr.trim(),
    `Codebook is not running for ${workspace} in this Devin Desktop window. Open Codebook here, run Codebook: Set Up AI Chat, then reload the window.`,
  )
})

// Value: protects=the server definition VS Code hands to its Copilot harness, which starts dist/cursorMcpBridge.js of the installed VSIX with `vscode` as its last argument; fails_when=the bundled bridge ignores the argument and answers with Cursor's sentence, or lets the read error with its path through; no_claim=a connection to a live window (the bridge tests cover it), only the packaged file and its refusal
test("the packaged bridge started as VS Code's definition exits 1 with VS Code's recovery line when its window is gone", async () => {
  // Arrange
  const bridge = original.get('extension/dist/cursorMcpBridge.js')
  assert.ok(bridge, 'The VSIX holds extension/dist/cursorMcpBridge.js.')
  const unpacked = await mkdtemp(join(tmpdir(), 'codebook-vscode-bridge-')),
    bridgePath = join(unpacked, 'cursorMcpBridge.js')
  await writeFile(bridgePath, bridge)
  // Act
  const result = await new Promise((resolve) =>
    execFile(
      process.execPath,
      [bridgePath, join(unpacked, 'gone.connection.json'), 'vscode'],
      { cwd: unpacked, env: { PATH: process.env.PATH }, timeout: 60_000 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  )
  await rm(unpacked, { recursive: true, force: true })
  // Assert
  assert.equal(result.error?.code, 1)
  assert.equal(
    result.stderr.trim(),
    'Codebook VS Code bridge could not connect; nothing ran. Run Codebook: Set Up AI Chat in the VS Code window of this project, then send your message again.',
  )
})

// Value: protects=the Claude Code MCP entry, which starts dist/claudeMcpBridge.js of the installed VSIX; fails_when=the VSIX lacks the bridge, or the bundled bridge exits without its fixed recovery line when no Codebook window matches the Claude Code session; no_claim=a connection to a live window (the bridge tests cover it), only the packaged file and its refusal
test(
  'the packaged Claude Code bridge exits 1 with the recovery line when no Codebook window matches',
  // The bridge lists processes with a POSIX command to name its window, so on Windows it refuses with another sentence.
  { skip: process.platform === 'win32' },
  async () => {
    // Arrange
    const bridge = original.get('extension/dist/claudeMcpBridge.js')
    assert.ok(bridge, 'The VSIX holds extension/dist/claudeMcpBridge.js.')
    const unpacked = await mkdtemp(join(tmpdir(), 'codebook-claude-bridge-')),
      agentDirectory = join(unpacked, 'agent'),
      workspace = join(await realpath(unpacked), 'workspace'),
      bridgePath = join(unpacked, 'claudeMcpBridge.js')
    await mkdir(agentDirectory)
    await mkdir(workspace)
    await writeFile(bridgePath, bridge)
    // Act
    const result = await new Promise((resolve) =>
      execFile(
        process.execPath,
        [bridgePath, agentDirectory],
        {
          cwd: workspace,
          env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: workspace },
          timeout: 60_000,
        },
        (error, stdout, stderr) => resolve({ error, stdout, stderr }),
      ),
    )
    await rm(unpacked, { recursive: true, force: true })
    // Assert
    assert.equal(result.error?.code, 1)
    assert.equal(
      result.stderr.trim(),
      `Codebook is not running for ${workspace} in this VS Code window. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Claude Code session.`,
    )
  },
)

// Value: protects=the Antigravity MCP entry, which starts the same dist/claudeMcpBridge.js of the installed VSIX with `antigravity` as its second argument: the bundled bridge words its refusal for Antigravity, takes the window's folder from its working folder (not from a Claude Code project variable of another window), names it by its last segment only, and exits 1 without a Codebook window of that folder; fails_when=the bundled bridge ignores the argument, names VS Code or Claude Code, decides by the Claude project variable, or writes the folder's full path; no_claim=a connection to a live window (the bridge tests cover it), only the packaged file and its refusal
test(
  "the packaged bridge started as Antigravity's entry exits 1 with Antigravity's recovery line when no Codebook window matches",
  // The bridge lists processes with a POSIX command to name its window, so on Windows it refuses with another sentence.
  { skip: process.platform === 'win32' },
  async () => {
    // Arrange
    const bridge = original.get('extension/dist/claudeMcpBridge.js')
    assert.ok(bridge, 'The VSIX holds extension/dist/claudeMcpBridge.js.')
    const unpacked = await mkdtemp(
        join(tmpdir(), 'codebook-antigravity-bridge-'),
      ),
      agentDirectory = join(unpacked, 'agent'),
      workspace = join(await realpath(unpacked), 'workspace'),
      bridgePath = join(unpacked, 'claudeMcpBridge.js')
    await mkdir(agentDirectory)
    await mkdir(workspace)
    await writeFile(bridgePath, bridge)
    // Act
    const result = await new Promise((resolve) =>
      execFile(
        process.execPath,
        [bridgePath, agentDirectory, 'antigravity'],
        {
          cwd: workspace,
          // A Claude Code project folder of another window must not decide the window.
          env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: unpacked },
          timeout: 60_000,
        },
        (error, stdout, stderr) => resolve({ error, stdout, stderr }),
      ),
    )
    await rm(unpacked, { recursive: true, force: true })
    // Assert
    assert.equal(result.error?.code, 1)
    assert.equal(
      result.stderr.trim(),
      // The line names the folder by its last segment only, so no home folder's path lands in a log; `workspace` (the working folder), not the project variable's folder.
      'Codebook is not running for workspace in this Antigravity window; nothing ran. Open this folder in Antigravity with Codebook enabled, run Codebook: Set Up AI Chat, then reload the window and ask again.',
    )
  },
)

// Value: protects=every node or tsx server run of the installed VSIX, which imports dist/nodeRequestContext.js into the learner's Node before the server's entry (`node --import`): a preload bundle that throws at load fails the package build, naming the preload and its error, instead of shipping and breaking each such run where only native QA would see it; fails_when=the isolated load no longer imports the shipped preload in a Node process of its own, or accepts a preload whose process exits non-zero or writes to stderr; why_new=Cycle 0155 review round (the VSIX ships an esbuild bundle of the preload, not the compiler's output the tests import, and nothing loaded it); seam=loadBuiltExtension on the real VSIX's entries with the preload's bytes replaced; no_claim=a learner's server run, or the preload on a Node other than the build's
test('a VSIX whose node request-context preload throws at load fails the isolated load, naming the preload and its error', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/nodeRequestContext.js',
    Buffer.from('throw new Error("preload broke at load");\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged node request-context preload did not load cleanly in a fresh Node outside the checkout, or left no request-context holder.',
  )
  assert.equal(failure?.actual.code, 1)
  assert.equal(failure?.actual.stdout, '')
  assert.match(failure?.actual.stderr ?? '', /^Error: preload broke at load$/m)
})

// Value: protects=a learner's secret in a line that a figure of the installed publisher shows; fails_when=the shipped search for secrets does not load or hides nothing and the package is still built, so figures are refused everywhere or print the value; why_new=Cycle 0198 ships the search as a bundle of its own; surviving=a figure drawn in a checkout, whose search is the compiler's output; seam=loadBuiltExtension on the real archive's entries
test('a VSIX whose search for secrets hides nothing fails the isolated load, naming the figure of the Wiki publisher', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/wikiFigureSource.js',
    Buffer.from(
      // A page's sources go through one gate; this one lets everything pass.
      'exports.readFigureSource = (lines) => ({ raw: lines, shown: lines, repeatsHidden: () => false, flow: () => ({}), guarded: () => ({}), gateWith: () => ({ repeatIn: () => undefined }), behind() { return this } });\n',
    ),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged Wiki publisher did not draw a figure with its possible secrets hidden outside the checkout.',
  )
  assert.equal(
    failure?.actual.stdout,
    '["const token = &#39;low-entropy-sample&#39;"]',
  )
})

// Value: protects=a Wiki written in VS Code's Copilot Chat, which runs the publisher from a copy of the skill's folder; fails_when=the folder lacks its own search for secrets, so every draft is refused there; why_new=Cycle 0209, seen in the first draft written by that chat; seam=loadBuiltExtension on the real archive's entries; no_claim=that VS Code copies the folder whole
test('a VSIX whose skill folder cannot draw a figure on its own fails the isolated load', async () => {
  // Arrange
  const entries = new Map(original)
  entries.delete('extension/skills/codebook/wiki-figure-source.cjs')

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged Wiki publisher did not draw a figure from a copy of the skill folder alone.',
  )
})

// Value: protects=every node or tsx launch of the installed VSIX (a Node script run, a node-server run, an app's own API server), which requires dist/baselineTierOff.js into the learner's Node before every other module (`node --require`): a switch bundle that throws at load fails the package build, naming the switch and its error, instead of shipping and stopping each such run before its first line; fails_when=the isolated load no longer requires the shipped switch in a Node process of its own, or accepts a switch whose process exits non-zero or writes to stderr; why_new=Cycle 0168 ship fixing cycle 1 ships the switch as its own bundled entry; seam=loadBuiltExtension on the real VSIX's entries with the switch's bytes replaced; no_claim=that the switch turns the compiler off (baselineTierBreakpoint.test.ts runs it)
test('a VSIX whose baseline switch throws at load fails the isolated load, naming the switch and its error', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/baselineTierOff.js',
    Buffer.from('throw new Error("switch broke at load");\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged baseline switch did not load cleanly in a fresh Node outside the checkout, did not set --no-sparkplug, or left its trace in process.execArgv, require.cache or Module._pathCache.',
  )
  assert.equal(failure?.actual.code, 1)
  assert.equal(failure?.actual.stdout, '')
  assert.match(failure?.actual.stderr ?? '', /^Error: switch broke at load$/m)
})

// Value: protects=every node or tsx launch of the installed VSIX: the shipped baseline switch must set V8's --no-sparkplug flag and erase its own --require entry and module before the learner's code runs, else a stop inside a callback never pauses on Node 24 and later (Cycle 0167) and the learner's code sees the extension's path; fails_when=the isolated load accepts a switch that loads silently and exits 0 but sets no flag, or no longer reads process.execArgv and require.cache after it (an empty file passed the check of ship fixing cycle 1, the ship review's pass 2 finding); why_new=Cycle 0168 ship fixing cycle 2; seam=loadBuiltExtension on the real VSIX's entries with an empty switch; no_claim=that the flag makes the stop pause (baselineTierBreakpoint.test.ts runs that on the compiler's output)
test('a VSIX whose baseline switch sets no flag fails the isolated load', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/baselineTierOff.js',
    Buffer.from('"use strict";\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged baseline switch did not load cleanly in a fresh Node outside the checkout, did not set --no-sparkplug, or left its trace in process.execArgv, require.cache or Module._pathCache.',
  )
  assert.deepEqual(failure?.actual, {
    code: 0,
    stdout:
      '{"flags":[],"execArgv":["baselineTierOff.js"],"requireCache":["baselineTierOff.js"],"resolvedPaths":["baselineTierOff.js"]}',
    stderr: '',
  })
})

// Value: protects=a package build whose temporary folder's name holds the baseline switch's name (TMPDIR=/tmp/baselineTierOff-ci) accepts a good VSIX: the isolated load's probe names the switch by its file name only, so the recorder and probe files it writes there are no trace of the switch; fails_when=the probe matches the switch's name anywhere in a path (the ship review's pass 3 finding: the recorder's and the probe's paths matched and the build rejected a valid VSIX); why_new=Cycle 0168 ship fixing cycle 3; seam=loadBuiltExtension on the real VSIX's entries with TMPDIR set to a folder so named; no_claim=Windows, where the temporary folder comes from TEMP
test('a good VSIX passes the isolated load when the temporary folder’s name holds the baseline switch’s name', async () => {
  // Arrange
  const temporaryFolder = join(directory, 'baselineTierOff-ci')
  await mkdir(temporaryFolder)
  const suiteTemporaryFolder = process.env.TMPDIR
  process.env.TMPDIR = temporaryFolder

  // Act
  let failure
  try {
    failure = await loadBuiltExtension(original).then(
      () => undefined,
      (error) => error,
    )
  } finally {
    // The suite's other tests keep its own temporary folder.
    if (suiteTemporaryFolder === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = suiteTemporaryFolder
  }

  // Assert
  assert.deepEqual(failure?.actual, undefined)
  assert.equal(failure, undefined)
})

// Value: protects=the request context of every node or tsx server run of the installed VSIX: the shipped preload must leave `globalThis[Symbol.for('codebook.request')]` defined in the process it loads into, the holder a declared stop's evaluate reads; fails_when=the isolated load accepts a preload that loads cleanly but installs no holder, so a run's declared stops could no longer tell which request's handling started the stopped work; why_new=Cycle 0155 review round; seam=loadBuiltExtension on the real VSIX's entries with an empty preload; no_claim=what the holder records for a request (nodeRequestContextPreload.test.ts covers it on the compiler's output)
test('a VSIX whose node request-context preload loads but installs no request-context holder fails the isolated load', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/nodeRequestContext.js',
    Buffer.from('"use strict";\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged node request-context preload did not load cleanly in a fresh Node outside the checkout, or left no request-context holder.',
  )
  assert.deepEqual(failure?.actual, {
    code: 0,
    stdout: 'undefined',
    stderr: '',
  })
})

// Value: protects=every `loader: "bun"` server run of the installed VSIX, which preloads dist/bunInspectorBootstrap.js into the learner's Bun (`bun --preload`): a bootstrap bundle that does not parse fails the package build, naming the bootstrap, instead of shipping; fails_when=the isolated load no longer parses the shipped bootstrap, or accepts one whose parse exits non-zero; why_new=Cycle 0155 review round (the package job installs no Bun, so the bootstrap is parsed with `node --check`, not loaded); seam=loadBuiltExtension on the real VSIX's entries with the bootstrap's bytes replaced; no_claim=that the bootstrap loads in Bun or opens its inspector (native QA's `loader: "bun"` runs show that)
test('a VSIX whose Bun inspector bootstrap does not parse fails the isolated load, naming the bootstrap', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/bunInspectorBootstrap.js',
    Buffer.from('const = 1\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged Bun inspector bootstrap does not parse.',
  )
  assert.equal(failure?.actual.code, 1)
  assert.equal(failure?.actual.stdout, '')
  assert.match(
    failure?.actual.stderr ?? '',
    /^SyntaxError: Unexpected token '='$/m,
  )
})

// Value: protects=every `loader: "bun"` node-script run of the installed VSIX, which preloads dist/bunScriptBootstrap.mjs as ESM into the learner's Bun (`--preload`): a script bootstrap bundle that does not parse fails the package build, naming the script bootstrap, instead of shipping; fails_when=the isolated load no longer parses the shipped ESM script bootstrap or accepts malformed syntax; why_new=Cycle 0185 ships the ESM script bootstrap as its own bundled entry; seam=loadBuiltExtension on the real VSIX's entries with the script bootstrap's bytes replaced; no_claim=that Bun executes the top-level await hold (bunScriptBootstrap.test.ts proves that under real Bun)
test('a VSIX whose Bun script bootstrap does not parse fails the isolated load, naming the script bootstrap', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/bunScriptBootstrap.mjs',
    Buffer.from('const = 1\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged Bun script bootstrap does not parse.',
  )
  assert.equal(failure?.actual.code, 1)
  assert.equal(failure?.actual.stdout, '')
  assert.match(
    failure?.actual.stderr ?? '',
    /^SyntaxError: Unexpected token '='$/m,
  )
})

test('a VSIX whose Node-native test bootstrap does not load fails the isolated load, naming the bootstrap', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/nodeNativeTestBootstrap.js',
    Buffer.from('const = 1\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged Node-native test bootstrap did not load cleanly in a fresh Node outside the checkout.',
  )
  assert.equal(failure?.actual.code, 1)
})

test('a VSIX whose Node-native test reporter does not export a function fails the isolated load, naming the reporter', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension/dist/nodeNativeTestReporter.js',
    Buffer.from('module.exports = { notAFunction: true }\n'),
  )

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged Node-native test reporter did not load as a callable reporter function outside the checkout.',
  )
  assert.equal(failure?.actual.stdout, '{"cjs":"object","esmDefault":"object"}')
})

// Value: protects=every `adapter: "bun-test"` test run of the installed VSIX, which preloads dist/bunTestBootstrap.js into the learner's `bun test` (`--preload`): a test bootstrap bundle that does not parse fails the package build, naming the test bootstrap, instead of shipping; fails_when=the isolated load no longer parses the shipped test bootstrap, or accepts one whose parse exits non-zero, or names the server's bootstrap instead; why_new=Cycle 0156 Task 2 ships the test bootstrap as its own bundled entry; seam=loadBuiltExtension on the real VSIX's entries with the test bootstrap's bytes replaced; no_claim=that the bootstrap holds a test under Bun (the real-Bun node-test tests show that)
test('a VSIX whose Bun test bootstrap does not parse fails the isolated load, naming the test bootstrap', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set('extension/dist/bunTestBootstrap.js', Buffer.from('const = 1\n'))

  // Act
  const failure = await loadBuiltExtension(entries).then(
    () => undefined,
    (error) => error,
  )

  // Assert
  assert.equal(
    failure?.message.split('\n')[0],
    'The packaged Bun test bootstrap does not parse.',
  )
  assert.equal(failure?.actual.code, 1)
  assert.equal(failure?.actual.stdout, '')
  assert.match(
    failure?.actual.stderr ?? '',
    /^SyntaxError: Unexpected token '='$/m,
  )
})

test('the packaged manifest gives the two Activity Bar containers different icon files, both shipped', () => {
  // Arrange
  const manifest = JSON.parse(original.get('extension/package.json'))

  // Act
  const icons = Object.fromEntries(
    manifest.contributes.viewsContainers.activitybar.map((container) => [
      container.id,
      container.icon,
    ]),
  )

  // Assert
  assert.deepEqual(icons, {
    codebook: 'src/assets/book.svg',
    codebookLearning: 'src/assets/learning.svg',
  })
  assert.ok(original.has('extension/src/assets/learning.svg'))
})

test('a coherent SHA-256 Git revision survives real archive checking', async () => {
  // Arrange
  const entries = new Map(original),
    build = JSON.parse(entries.get('extension/dist/build.json'))
  build.revision =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  replaceFile(entries, 'dist/build.json', Buffer.from(JSON.stringify(build)))
  const manifest = JSON.parse(entries.get('extension/package-manifest.json'))
  manifest.build = build
  replaceFile(
    entries,
    'package-manifest.json',
    Buffer.from(JSON.stringify(manifest)),
  )
  const path = await writeArchive(entries, 'sha256-revision')
  // Act
  const checked = await verifyPackageContent(await readVsixEntries(path))
  // Assert
  assert.equal(
    checked.build.revision,
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  )
})

test('the packaged tool inventory records actual pnpm and resolved compiler versions and the oldest Node the Vite launcher bundle still parses on', () => {
  // Arrange / Act
  const inventory = JSON.parse(original.get('extension/package-manifest.json'))
  // Assert
  assert.deepEqual(inventory.tools, {
    node: process.versions.node,
    pnpm: '12.31.0',
    esbuild: '0.28.2',
    bundleTarget: 'node20.19',
    vsce: '4.0.0',
    typescript: '6.0.3',
  })
})

/** Reads a dotted `major.minor.patch` version as numbers, so two floors compare as versions and not as text. @example versionParts('1.107.0') // => [1, 107, 0] */
const versionParts = (version) => version.split('.').map(Number)

/** The VS Code version Antigravity IDE 2.10.0 is built on, which is the oldest editor the install floor may sit above (Issue 412, decision D2). */
const OLDEST_SUPPORTED_EDITOR_BASE = '1.107.0'

// Value: protects=the one install floor of Codebook: the extension's `engines.vscode`, its `@types/vscode` pin and the private host-event recorder's `engines.vscode` name the same version, so the types the code compiles against never describe an API above what the manifest lets an editor install; fails_when=the three versions differ (the code compiles against newer types than the manifest admits, or the recorder installs where Codebook does not); no_claim=that an editor of that version runs Codebook (the native check installs the VSIX there); reads the manifests on disk, not an installed editor
test('the extension manifest, its @types/vscode pin and the host-event recorder name one install floor', async () => {
  // Arrange
  const extension = JSON.parse(
    await readFile(join(repository, 'extension/package.json'), 'utf8'),
  )
  const recorder = JSON.parse(
    await readFile(
      join(repository, 'tools/host-event-recorder/package.json'),
      'utf8',
    ),
  )
  // Act
  const floors = {
    engine: extension.engines.vscode,
    types: `^${extension.devDependencies['@types/vscode']}`,
    recorder: recorder.engines.vscode,
  }
  // Assert
  assert.equal(floors.types, floors.engine)
  assert.equal(floors.recorder, floors.engine)
})

// Value: protects=Antigravity IDE's installability: its VS Code base is 1.107.0 and its install path refuses an extension whose `engines.vscode` is above that, so a floor above it makes the VSIX uninstallable there (measured in Issue 412's experiment E1); fails_when=the extension's `engines.vscode` names a version above 1.107.0, or a range that is no caret range of a full version; no_claim=support of any editor between 1.107 and 1.119, which are not tested, or that Codebook runs in Antigravity (the native check does)
test('the install floor is not above the VS Code version Antigravity IDE is built on', async () => {
  // Arrange
  const extension = JSON.parse(
    await readFile(join(repository, 'extension/package.json'), 'utf8'),
  )
  // Act
  const floor = /^\^(\d+\.\d+\.\d+)$/.exec(extension.engines.vscode)?.[1]
  // Assert
  assert.ok(
    floor,
    `engines.vscode is a caret range: ${extension.engines.vscode}`,
  )
  const [major, minor, patch] = versionParts(floor)
  const [baseMajor, baseMinor, basePatch] = versionParts(
    OLDEST_SUPPORTED_EDITOR_BASE,
  )
  assert.ok(
    major < baseMajor ||
      (major === baseMajor &&
        (minor < baseMinor || (minor === baseMinor && patch <= basePatch))),
    `engines.vscode ${extension.engines.vscode} is above ${OLDEST_SUPPORTED_EDITOR_BASE}`,
  )
})

/** What the extension host of Antigravity IDE 2.10.0 (Node 22.21.1) lacks and Node 23 to 25 added: language and runtime APIs the extension's own bundle must never call, because the host has no such function or class and the call throws at run time. A name here appears in the bundle only as code that runs. */
const NODE_23_TO_25_ADDITIONS = [
  { name: 'RegExp.escape', pattern: /\bRegExp\.escape\b/ },
  { name: 'Error.isError', pattern: /\bError\.isError\b/ },
  { name: 'Float16Array', pattern: /\bFloat16Array\b/ },
  { name: 'Math.f16round', pattern: /\bMath\.f16round\b/ },
  { name: 'Math.sumPrecise', pattern: /\bMath\.sumPrecise\b/ },
  { name: 'Atomics.pause', pattern: /\bAtomics\.pause\b/ },
  { name: 'Promise.try', pattern: /\bPromise\.try\b/ },
  { name: 'Intl.DurationFormat', pattern: /\bIntl\.DurationFormat\b/ },
  { name: 'URLPattern', pattern: /\bURLPattern\b/ },
  {
    name: 'Uint8Array.fromBase64 or fromHex',
    pattern: /\bUint8Array\.from(?:Base64|Hex)\b/,
  },
  {
    name: 'toBase64, toHex, setFromBase64 or setFromHex',
    pattern: /\.(?:toBase64|toHex|setFromBase64|setFromHex)\(/,
  },
]

/** The bundles the editor's own extension host loads, so Antigravity's Node 22 runs them: the extension itself and the Wiki reader's page worker, a worker thread that module starts in the host's process. The bridges, the Vite launcher and the bootstraps run on the learner's own Node or Bun, not on the host's. */
const EDITOR_HOST_BUNDLES = [
  'extension/dist/extension.js',
  'extension/dist/wikiPageWorker.js',
]

// Value: protects=Codebook activating in an editor whose extension host runs Node 22 (Antigravity IDE 2.10.0): the bundles that host loads (the extension and the Wiki page worker) name none of the Node 23 to 25 additions in the list, so no call to a function that host lacks hides in code the install floor lets through; fails_when=the shipped `dist/extension.js` or `dist/wikiPageWorker.js` names one of the listed APIs (a dependency's feature check included, which is then to be judged by hand); no_claim=every Node 23+ API (the list is the additions the bundle could reach, not all of them) and the bridges, which run on the learner's own Node 24 or newer, not on the host's
test('the bundles the editor host loads name no API that Node 22 lacks and Node 23 to 25 added', () => {
  // Arrange
  const bundles = EDITOR_HOST_BUNDLES.map((path) => ({
    path,
    text: original.get(path).toString('utf8'),
  }))
  // Act
  const named = bundles.flatMap(({ path, text }) =>
    NODE_23_TO_25_ADDITIONS.filter(({ pattern }) => pattern.test(text)).map(
      ({ name }) => `${path}: ${name}`,
    ),
  )
  // Assert
  assert.deepEqual(named, [])
})

// Value: protects=the Node 23 to 25 scan above can fail: every pattern of the list matches a call to the API it names; fails_when=a pattern is mistyped, loses its word boundary or its dot, or a pattern is added without a sample here, so the scan passes while naming nothing it was written to find; no_claim=that a bundle holds no such call (the scan above reads the bundles)
test('every pattern of the Node 22 API scan matches a sample call of the API it names', () => {
  // Arrange
  const samples = {
    'RegExp.escape': 'RegExp.escape(text)',
    'Error.isError': 'if (Error.isError(value)) {}',
    Float16Array: 'new Float16Array(2)',
    'Math.f16round': 'Math.f16round(1.337)',
    'Math.sumPrecise': 'Math.sumPrecise([0.1, 0.2])',
    'Atomics.pause': 'Atomics.pause()',
    'Promise.try': 'Promise.try(() => work())',
    'Intl.DurationFormat': 'new Intl.DurationFormat("en")',
    URLPattern: 'new URLPattern({ pathname: "/a" })',
    'Uint8Array.fromBase64 or fromHex': 'Uint8Array.fromHex("ff")',
    'toBase64, toHex, setFromBase64 or setFromHex': 'bytes.toBase64()',
  }
  // Act
  const missed = NODE_23_TO_25_ADDITIONS.filter(
    ({ name, pattern }) => !pattern.test(samples[name] ?? ''),
  ).map(({ name }) => name)
  // Assert
  assert.deepEqual(missed, [])
  assert.deepEqual(
    NODE_23_TO_25_ADDITIONS.map(({ name }) => name),
    Object.keys(samples),
  )
})

for (const [label, revision] of [
  ['short-sha1', 'a'.repeat(39)],
  ['long-sha1', 'a'.repeat(41)],
  ['short-sha256', 'a'.repeat(63)],
  ['long-sha256', 'a'.repeat(65)],
  ['uppercase', 'A'.repeat(64)],
  ['non-hex', 'g'.repeat(40)],
]) {
  test(`a coherent archive with a ${label} Git revision is rejected before installation`, async () => {
    // Arrange
    const entries = new Map(original),
      build = JSON.parse(entries.get('extension/dist/build.json'))
    build.revision = revision
    replaceFile(entries, 'dist/build.json', Buffer.from(JSON.stringify(build)))
    const manifest = JSON.parse(entries.get('extension/package-manifest.json'))
    manifest.build = build
    replaceFile(
      entries,
      'package-manifest.json',
      Buffer.from(JSON.stringify(manifest)),
    )
    const path = await writeArchive(entries, `invalid-revision-${label}`)
    // Act / Assert
    await assert.rejects(
      verifyPackageContent(await readVsixEntries(path)),
      /Invalid Git revision/,
    )
  })
}

test('a duplicate dependency notice is rejected before checking its repeated content', async () => {
  // Arrange: the duplicate also has a wrong hash, so rejection must precede another content check.
  const entries = new Map(original),
    manifest = JSON.parse(entries.get('extension/package-manifest.json'))
  manifest.dependencies[0].notices.push({
    ...manifest.dependencies[0].notices[0],
    sha256: '0'.repeat(64),
  })
  replaceFile(
    entries,
    'package-manifest.json',
    Buffer.from(JSON.stringify(manifest)),
  )
  const path = await writeArchive(entries, 'duplicate-dependency-notice')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /Duplicate dependency notice/,
  )
})

test('the standalone checker reports the actual VSIX checksum without executing its extension code', async () => {
  // Arrange: a coherent archive contains a throwing entry, which the checker must never run.
  const entries = new Map(original)
  replaceFile(
    entries,
    'dist/extension.js',
    Buffer.from('throw new Error("must not execute checker input");'),
  )
  const path = await writeArchive(entries, 'non-executing-check')
  // Act
  const result = await runPackageCommand(
    process.execPath,
    [join(repository, 'extension/scripts/check-package.mjs'), path],
    directory,
  )
  // Assert
  const checked = JSON.parse(result.stdout)
  assert.equal(checked.extension.name, 'codebook')
  assert.equal(
    checked.sha256,
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
  )
  assert.equal(result.stderr, '')
})

test('replacing the input pathname during archive validation cannot change the reported verified checksum', async () => {
  // Arrange: an atomic replacement after ZIP acquisition leaves the original opened bytes available.
  const path = await writeArchive(original, 'concurrent-check'),
    expected = await readFile(path)
  const preload = join(directory, 'replace-after-open.mjs')
  await writeFile(
    preload,
    `import yauzl from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve('yauzl')).href)};
import { rename, writeFile } from 'node:fs/promises';
const path = process.argv.at(-1);
for (const method of ['openPromise', 'fromBufferPromise']) {
  const original = yauzl[method];
  yauzl[method] = async function(...args) {
    const archive = await original.apply(this, args);
    await writeFile(path + '.replacement', 'This replacement is not a ZIP.\\n');
    await rename(path + '.replacement', path);
    return archive;
  };
}
`,
  )
  // Act
  const result = await runPackageCommand(
    process.execPath,
    [
      '--import',
      preload,
      join(repository, 'extension/scripts/check-package.mjs'),
      path,
    ],
    directory,
  )
  // Assert: the receipt describes the validated snapshot, even though that pathname now contains invalid bytes.
  const checked = JSON.parse(result.stdout)
  assert.equal(
    checked.sha256,
    createHash('sha256').update(expected).digest('hex'),
  )
  assert.equal(checked.bytes, expected.length)
  assert.equal(await readFile(path, 'utf8'), 'This replacement is not a ZIP.\n')
  assert.equal(result.stderr, '')
})

for (const file of [
  'dist/extension.js',
  'src/assets/book.svg',
  'src/assets/learning.svg',
  'src/assets/codebook-debug.bash',
  'src/assets/codebook-php-reader.php',
  'src/assets/codebook-php-lines.php',
  'src/assets/codebook-php-lines-known.php',
  'src/assets/codebook-php-check.php',
  'skills/codebook/SKILL.md',
]) {
  test(`a VSIX missing ${file} is rejected before installation`, async () => {
    // Arrange
    const entries = new Map(original)
    entries.delete(`extension/${file}`)
    const path = await writeArchive(
      entries,
      `missing-${file.replaceAll('/', '-')}`,
    )
    // Act / Assert
    await assert.rejects(
      verifyPackageContent(await readVsixEntries(path)),
      /missing or extra|Missing package file/,
    )
  })
}

test('an archive with a non-codebook skill body is rejected even when its self-declared hash matches', async () => {
  // Arrange
  const entries = new Map(original)
  replaceFile(
    entries,
    'skills/codebook/SKILL.md',
    Buffer.from('---\nname: other\ndescription: Wrong skill.\n---\n'),
  )
  const path = await writeArchive(entries, 'wrong-skill-body')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /canonical versioned codebook skill/,
  )
})

test('a VSIX cannot ship a credential in its bundled skill even when its self-declared hash matches', async () => {
  // Arrange
  const entries = new Map(original)
  const skill = entries
    .get('extension/skills/codebook/SKILL.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/SKILL.md',
    Buffer.from(`${skill}\nAuthorization: Bearer private-token\n`),
  )
  const path = await writeArchive(entries, 'skill-credential')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /connection-like or temporary identity material/,
  )
})

// Value: protects=a chat that follows SKILL.md to a reference finds that file in the installed extension; fails_when=a VSIX whose SKILL.md names references/deepwiki.md but lacks that file passes the package check, or its refusal is not the fixed sentence that names the entry; changed_in=Cycle 0169 /gstack-ship pass 2 (Codex P0-2: the refusal printed the name read from SKILL.md, so it now names the entry and the kind of refusal only); no_claim=that a chat reads the file (native checks)
test('a VSIX without a reference its SKILL.md names is rejected as an entry that names a reference the package lacks', async () => {
  // Arrange
  const entries = new Map(original)
  entries.delete('extension/skills/codebook/references/deepwiki.md')
  const path = await writeArchive(entries, 'missing-named-reference')
  // Act / Assert
  await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
    message:
      'Bundled skill entry names a reference the package lacks: skills/codebook/SKILL.md',
  })
})

// Value: protects=every shipped reference is one that SKILL.md routes a chat to; fails_when=a VSIX ships references/deepwiki.md while its SKILL.md (hash consistent with the inventory) no longer names it, and the package check passes or does not name the file; no_claim=which request a name routes (skillStructure.test.ts pins the routing on the source tree)
test('a VSIX with a packaged reference its SKILL.md does not name is rejected, naming that reference', async () => {
  // Arrange
  const entries = new Map(original)
  const skill = entries
    .get('extension/skills/codebook/SKILL.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/SKILL.md',
    Buffer.from(skill.replaceAll('references/deepwiki.md', 'the Wiki file')),
  )
  const path = await writeArchive(entries, 'unnamed-reference')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /Bundled skill reference that SKILL\.md does not name: skills\/codebook\/references\/deepwiki\.md/,
  )
})

// Value: protects=Antigravity's agent, which reads 46,080 bytes of a file and stops, reads each reference whole; fails_when=a VSIX whose references/deepwiki.md holds 46,081 bytes (hash consistent) passes the package check, or the refusal is not the fixed sentence that names the file and the limit; changed_in=Cycle 0169 /gstack-ship pass 2 (every refusal of the skill check is built from the file and the kind alone, so it no longer counts the bytes); no_claim=how other chats read a file
test('a VSIX with a reference over 46,080 bytes is rejected, naming the reference and the limit', async () => {
  // Arrange
  const entries = new Map(original)
  const reference = entries.get(
    'extension/skills/codebook/references/deepwiki.md',
  )
  replaceFile(
    entries,
    'skills/codebook/references/deepwiki.md',
    Buffer.concat([
      reference,
      Buffer.from('x'.repeat(46_081 - reference.length)),
    ]),
  )
  const path = await writeArchive(entries, 'oversized-reference')
  // Act / Assert
  await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
    message:
      'Bundled skill reference is over 46080 bytes: skills/codebook/references/deepwiki.md',
  })
})

// Value: protects=every /codebook chat loads a short SKILL.md (at most 9,000 bytes, because Devin Desktop leaves a skill of 12,000 characters out of the conversation) and reads the detail from references; fails_when=a VSIX whose SKILL.md holds 9,001 bytes (hash consistent) passes the package check, or the refusal is not the fixed sentence that names the file and the limit; changed_in=Cycle 0169 /gstack-ship pass 2 (every refusal of the skill check is built from the file and the kind alone, so it no longer counts the bytes); no_claim=the token count a chat spends on it
test('a VSIX whose SKILL.md is over 9,000 bytes is rejected, naming the entry and the limit', async () => {
  // Arrange
  const entries = new Map(original)
  const skill = entries.get('extension/skills/codebook/SKILL.md')
  replaceFile(
    entries,
    'skills/codebook/SKILL.md',
    Buffer.concat([skill, Buffer.from('x'.repeat(9_001 - skill.length))]),
  )
  const path = await writeArchive(entries, 'oversized-skill-entry')
  // Act / Assert
  await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
    message: 'Bundled skill entry is over 9000 bytes: skills/codebook/SKILL.md',
  })
})

// Value: protects=a chat never meets an unfilled setup placeholder: the setup copies and fills in only SKILL.md, so a reference must hold none; fails_when=a VSIX whose references/browser-and-server-runs.md holds {{CODEBOOK_PUBLISHER_PATH}} (hash consistent) passes the package check, or the refusal is not the fixed sentence that names the file; changed_in=Cycle 0169 /gstack-ship pass 2 (Codex P0-2: the refusal printed the matched placeholder, file text, so it now names the file and the kind of refusal only); no_claim=the setup's replacement itself (skillStructure.test.ts and the deployment tests)
test('a VSIX with a reference holding a setup placeholder is rejected, naming the reference and the kind of refusal', async () => {
  // Arrange
  const entries = new Map(original)
  const reference = entries
    .get('extension/skills/codebook/references/browser-and-server-runs.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/references/browser-and-server-runs.md',
    Buffer.from(
      `${reference}\nPublish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`,
    ),
  )
  const path = await writeArchive(entries, 'reference-setup-marker')
  // Act / Assert
  await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
    message:
      'Bundled skill reference holds a setup placeholder, which only SKILL.md may hold: skills/codebook/references/browser-and-server-runs.md',
  })
})

// Value: protects=a reference may quote code with double braces that is no setup placeholder, such as JSX's style={{ … }}; fails_when=the package check refuses any {{ in a reference, so a reference that quotes a React style object cannot ship; no_claim=placeholders the setup does not fill (any upper-case {{NAME}} stays refused, the test above)
test('a VSIX with a reference quoting a JSX style object in double braces passes the package check', async () => {
  // Arrange
  const entries = new Map(original)
  const reference = entries
    .get('extension/skills/codebook/references/browser-and-server-runs.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/references/browser-and-server-runs.md',
    Buffer.from(
      `${reference}\nA heading may read <h1 style={{ color: 'red' }}>.\n`,
    ),
  )
  const path = await writeArchive(entries, 'reference-jsx-style')
  // Act / Assert
  await assert.doesNotReject(verifyPackageContent(await readVsixEntries(path)))
})

// Value: protects=every setup copy (Cursor, Devin Desktop, Claude Code, Antigravity) names the installed skill folder that holds the references, which it can only do when SKILL.md holds {{CODEBOOK_PUBLISHER_PATH}}; fails_when=a VSIX whose SKILL.md (hash consistent) lost the placeholder passes the package check, or the refusal does not name the placeholder and the entry; no_claim=the setup's replacement itself (skillStructure.test.ts and the deployment tests)
test('a VSIX whose SKILL.md holds no publisher placeholder is rejected, naming the placeholder and the entry', async () => {
  // Arrange
  const entries = new Map(original)
  const skill = entries
    .get('extension/skills/codebook/SKILL.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/SKILL.md',
    Buffer.from(
      skill.replaceAll('{{CODEBOOK_PUBLISHER_PATH}}', 'publish-wiki.mjs'),
    ),
  )
  const path = await writeArchive(entries, 'entry-without-placeholder')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /Bundled skill entry holds no setup placeholder \{\{CODEBOOK_PUBLISHER_PATH\}\}, so a setup copy would name no skill folder: skills\/codebook\/SKILL\.md/,
  )
})

// Value: protects=SKILL.md holds only {{CODEBOOK_PUBLISHER_PATH}} as its sole setup placeholder so no second unfilled placeholder reaches a chat; fails_when=a VSIX whose SKILL.md contains an unknown {{UNKNOWN_SETUP_MARKER}} passes verifyBundledSkillFiles or leaks the marker name into the refusal; no_claim=the substitution itself (skillStructure.test.ts)
test('a VSIX whose SKILL.md holds an unknown setup placeholder other than {{CODEBOOK_PUBLISHER_PATH}} is rejected without leaking the token', async () => {
  // Arrange
  const entries = new Map(original)
  const skill = entries
    .get('extension/skills/codebook/SKILL.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/SKILL.md',
    Buffer.from(`${skill}\nRead {{UNKNOWN_SETUP_MARKER}}.\n`),
  )
  const path = await writeArchive(entries, 'entry-unknown-placeholder')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    (error) => {
      assert.equal(
        error.message,
        'Bundled skill entry holds an unknown setup placeholder other than {{CODEBOOK_PUBLISHER_PATH}}: skills/codebook/SKILL.md',
      )
      assert.equal(error.message.includes('UNKNOWN_SETUP_MARKER'), false)
      return true
    },
  )
})

// Value: protects=no file of the bundled skill carries a credential, a loopback address or a session identity, references included; fails_when=a VSIX whose references/test-extension-script-runs.md holds an Authorization header (hash consistent) passes the package check, or the refusal does not name the file; no_claim=material the pattern does not describe
test('a VSIX cannot ship a credential in a reference of its bundled skill even when its self-declared hash matches', async () => {
  // Arrange
  const entries = new Map(original)
  const reference = entries
    .get('extension/skills/codebook/references/test-extension-script-runs.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/references/test-extension-script-runs.md',
    Buffer.from(`${reference}\nAuthorization: Bearer private-token\n`),
  )
  const path = await writeArchive(entries, 'reference-credential')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /connection-like or temporary identity material: skills\/codebook\/references\/test-extension-script-runs\.md/,
  )
})

// Value: protects=a refused skill file never reaches the CI log: the standalone checker prints the file and the kind of refusal, never the file's text; fails_when=the checker's printed error for a skill file holding a dummy bearer credential (at the start of a reference, right after the entry's front matter, or in place of the entry's front matter) carries the credential, or does not name the file; why_new=Cycle 0169 /gstack-ship pass 1 (Codex P0: a failed assert.doesNotMatch or assert.match put the whole text on the error, and the CLI printed it); seam=the real check-package.mjs process on a real ZIP; no_claim=errors of other package checks
for (const [label, file, plant, refusal] of [
  [
    'at the start of a reference',
    'skills/codebook/references/deepwiki.md',
    (text) => `# Notes\nBearer dummy-credential-for-the-leak-test\n${text}`,
    /Bundled skill contains connection-like or temporary identity material: skills\/codebook\/references\/deepwiki\.md/,
  ],
  [
    'right after the entry front matter',
    'skills/codebook/SKILL.md',
    (text) =>
      text.replace(
        '\n---\n',
        '\n---\nBearer dummy-credential-for-the-leak-test\n',
      ),
    /Bundled skill contains connection-like or temporary identity material: skills\/codebook\/SKILL\.md/,
  ],
  [
    'in place of the entry front matter',
    'skills/codebook/SKILL.md',
    (text) => `Bearer dummy-credential-for-the-leak-test\n${text}`,
    /Missing canonical versioned codebook skill: skills\/codebook\/SKILL\.md/,
  ],
]) {
  test(`the standalone checker refuses a dummy credential ${label} without printing it`, async () => {
    // Arrange
    const entries = new Map(original)
    replaceFile(
      entries,
      file,
      Buffer.from(plant(entries.get(`extension/${file}`).toString('utf8'))),
    )
    const path = await writeArchive(entries, `credential-not-printed ${label}`)
    // Act
    const result = await new Promise((resolve) =>
      execFile(
        process.execPath,
        [join(repository, 'extension/scripts/check-package.mjs'), path],
        { cwd: directory, timeout: 60_000 },
        (error, stdout, stderr) => resolve({ error, stdout, stderr }),
      ),
    )
    // Assert
    assert.equal(result.error?.code, 1)
    assert.match(result.stderr, refusal)
    assert.doesNotMatch(result.stderr, /dummy-credential-for-the-leak-test/)
  })
}

// Value: protects=the standalone checker ends a refusal through its own exit code: it prints the refusal and exits 1 without Node's uncaught-rejection path, whose process exit sometimes never ends on Linux after the archive was read (the package job then ran into a test's 60-second limit); fails_when=the checker lets the refusal reject at the top level, so Node prints its uncaught-error banner (the `Node.js v…` line and the internal frame that raised it); no_claim=the Linux hang itself, which no single run shows: a container run of 240 refusals measured it
test('the standalone checker ends a refusal by its own exit code, not through an uncaught rejection', async () => {
  // Arrange
  const entries = new Map(original)
  replaceFile(
    entries,
    'skills/codebook/references/deepwiki.md',
    Buffer.from(
      `# Notes\nBearer dummy-credential-for-the-leak-test\n${entries.get('extension/skills/codebook/references/deepwiki.md').toString('utf8')}`,
    ),
  )
  const path = await writeArchive(entries, 'refusal-own-exit')
  // Act
  const result = await new Promise((resolve) =>
    execFile(
      process.execPath,
      [join(repository, 'extension/scripts/check-package.mjs'), path],
      { cwd: directory, timeout: 60_000 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  )
  // Assert
  assert.equal(result.error?.code, 1)
  assert.match(
    result.stderr,
    /Bundled skill contains connection-like or temporary identity material: skills\/codebook\/references\/deepwiki\.md/,
  )
  assert.doesNotMatch(result.stderr, /triggerUncaughtException|^Node\.js v/m)
  assert.equal(result.stdout, '')
})

// Value: protects=a call without a VSIX path prints the usage sentence and exits 1 through the checker's own exit code; fails_when=the usage error rejects at the top level or exits 0; no_claim=the sentence's wording beyond the command it names
test('the standalone checker called without a path prints its usage and exits 1', async () => {
  // Arrange / Act
  const result = await new Promise((resolve) =>
    execFile(
      process.execPath,
      [join(repository, 'extension/scripts/check-package.mjs')],
      { cwd: directory, timeout: 60_000 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  )
  // Assert
  assert.equal(result.error?.code, 1)
  assert.match(
    result.stderr,
    /Usage: pnpm package:check \/path\/to\/codebook\.vsix/,
  )
  assert.doesNotMatch(result.stderr, /triggerUncaughtException|^Node\.js v/m)
})

/** A dummy 64-hex session identity (upper-case, so it also reads as a setup placeholder name inside double braces), built here so the source holds no 64-hex literal. */
const DUMMY_SESSION_IDENTITY = 'ABCDEF0123456789'.repeat(4)

// Value: protects=no refusal of the skill check carries text read from a skill file into the CI log or onto the error: not a matched placeholder, not a session identity in double braces, not a name read after references/; fails_when=the standalone checker's stdout or stderr, or any field of the in-process error (message, actual, expected, stack), holds the planted dummy text, or the refusal is not the fixed sentence that names the file and the kind; why_new=Cycle 0169 /gstack-ship pass 2 (Codex P0-2, outside voice 1: the placeholder check ran before the connection check and printed its match, and the missing-name refusal printed what followed references/); seam=the real check-package.mjs process and verifyPackageContent on a real ZIP; no_claim=errors of other package checks
for (const [label, file, plant, archiveName, planted, refusal] of [
  [
    'a session identity in double braces in a reference',
    'skills/codebook/references/explainer-recorded.md',
    (text) => `${text}\nResume {{${DUMMY_SESSION_IDENTITY}}} later.\n`,
    'planted-identity-in-braces',
    DUMMY_SESSION_IDENTITY,
    'Bundled skill contains connection-like or temporary identity material: skills/codebook/references/explainer-recorded.md',
  ],
  [
    'a setup placeholder in a reference',
    'skills/codebook/references/explainer-recorded.md',
    (text) =>
      `${text}\nPublish with {{DUMMY_PLACEHOLDER_FOR_THE_LEAK_TEST}}.\n`,
    'planted-placeholder',
    'DUMMY_PLACEHOLDER_FOR_THE_LEAK_TEST',
    'Bundled skill reference holds a setup placeholder, which only SKILL.md may hold: skills/codebook/references/explainer-recorded.md',
  ],
  [
    'a backticked name after references/ in the entry',
    'skills/codebook/SKILL.md',
    (text) =>
      `${text}\nAlso read \`references/dummy-name-for-the-leak-test\`.\n`,
    'planted-backticked-name',
    'dummy-name-for-the-leak-test',
    'Bundled skill entry names a reference the package lacks: skills/codebook/SKILL.md',
  ],
  [
    'a plain name after references/ in the entry',
    'skills/codebook/SKILL.md',
    (text) =>
      `${text}\nAlso read references/dummy-name-for-the-leak-test first.\n`,
    'planted-plain-name',
    'dummy-name-for-the-leak-test',
    'Bundled skill entry writes references/ other than at the start of a backticked reference name: skills/codebook/SKILL.md',
  ],
]) {
  test(`the package check refuses ${label} with a fixed sentence and prints none of the planted text`, async () => {
    // Arrange
    const entries = new Map(original)
    replaceFile(
      entries,
      file,
      Buffer.from(plant(entries.get(`extension/${file}`).toString('utf8'))),
    )
    const path = await writeArchive(entries, archiveName)
    // Act
    const printed = await new Promise((resolve) =>
      execFile(
        process.execPath,
        [join(repository, 'extension/scripts/check-package.mjs'), path],
        { cwd: directory, timeout: 60_000 },
        (error, stdout, stderr) => resolve({ error, stdout, stderr }),
      ),
    )
    const thrown = await verifyPackageContent(await readVsixEntries(path)).then(
      () => undefined,
      (error) => error,
    )
    // Assert
    assert.equal(printed.error?.code, 1)
    assert.equal(printed.stderr.includes(refusal), true)
    assert.equal(printed.stderr.includes(planted), false)
    assert.equal(printed.stdout.includes(planted), false)
    assert.equal(thrown?.message, refusal)
    assert.equal(thrown.actual, false)
    assert.equal(inspect(thrown, { depth: Infinity }).includes(planted), false)
  })
}

// Value: protects=a chat sent to a reference finds rules there, not an empty file; fails_when=a VSIX whose references/deepwiki.md (hash consistent) holds zero bytes or whitespace alone passes the package check, or the refusal does not name the file; why_new=Cycle 0169 /gstack-ship pass 1 (outside voice 4: a zero-byte reference passed); seam=a real ZIP read by readVsixEntries; no_claim=whether a reference that holds text holds the right rules (the docs tests)
for (const [label, content] of [
  ['zero bytes', ''],
  ['whitespace alone', ' \n\t\n'],
]) {
  test(`a VSIX whose reference holds ${label} is rejected, naming the reference`, async () => {
    // Arrange
    const entries = new Map(original)
    replaceFile(
      entries,
      'skills/codebook/references/deepwiki.md',
      Buffer.from(content),
    )
    const path = await writeArchive(entries, `empty-reference ${label}`)
    // Act / Assert
    await assert.rejects(
      verifyPackageContent(await readVsixEntries(path)),
      /Bundled skill reference is empty: skills\/codebook\/references\/deepwiki\.md/,
    )
  })
}

// Value: protects=the path a chat opens is the packaged file itself, whole: a backticked name in SKILL.md counts only when it equals a packaged reference path; fails_when=a VSIX whose SKILL.md (hash consistent) names deepwiki's reference only as `references/deepwiki.md.bak`, `references/deepwiki.mdx`, `references/deepwiki.md/notes.md` or `references/deepwiki.md.` (the dot inside the backticks) passes the package check, or the refusal is not the fixed sentence that names the entry; why_new=Cycle 0169 /gstack-ship pass 1 (Codex P2: the name pattern counted deepwiki.md inside deepwiki.md.bak); changed_in=Cycle 0169 /gstack-ship pass 2 (Codex P2-7, outside voice 8: the pattern stopped at a second slash and dropped a dot inside the backticks; Codex P0-2: the refusal printed the name read from SKILL.md); seam=a real ZIP read by readVsixEntries; no_claim=which request a name routes (skillStructure.test.ts)
for (const [named, archiveName] of [
  ['references/deepwiki.md.bak', 'named-deepwiki-md-bak'],
  ['references/deepwiki.mdx', 'named-deepwiki-mdx'],
  ['references/deepwiki.md/notes.md', 'named-deepwiki-md-notes'],
  ['references/deepwiki.md.', 'named-deepwiki-md-dot'],
]) {
  test(`a VSIX whose SKILL.md names deepwiki's reference only as \`${named}\` is rejected as an entry that names a reference the package lacks`, async () => {
    // Arrange
    const entries = new Map(original)
    const skill = entries
      .get('extension/skills/codebook/SKILL.md')
      .toString('utf8')
    replaceFile(
      entries,
      'skills/codebook/SKILL.md',
      Buffer.from(skill.replaceAll('`references/deepwiki.md`', `\`${named}\``)),
    )
    const path = await writeArchive(entries, archiveName)
    // Act / Assert
    await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
      message:
        'Bundled skill entry names a reference the package lacks: skills/codebook/SKILL.md',
    })
  })
}

// Value: protects=every reference name in SKILL.md is one the package check compares whole: a `references/` outside backticks, or inside them after other text, is refused instead of being read as some name; fails_when=a VSIX whose SKILL.md (hash consistent) writes deepwiki's reference as plain references/deepwiki.md, or as `see references/deepwiki.md`, passes the package check, or the refusal is not the fixed sentence that names the entry; why_new=Cycle 0169 /gstack-ship pass 2 (Codex P2-7, outside voice 8: names were read anywhere in the text, so a path the check never compared whole could pass); seam=a real ZIP read by readVsixEntries; no_claim=how a chat reads a name outside backticks
for (const [label, written, archiveName] of [
  ['outside backticks', 'references/deepwiki.md', 'loose-reference-plain'],
  [
    'inside backticks after other text',
    '`see references/deepwiki.md`',
    'loose-reference-mid-token',
  ],
]) {
  test(`a VSIX whose SKILL.md writes deepwiki's reference ${label} is rejected as an entry that writes references/ outside a backticked name`, async () => {
    // Arrange
    const entries = new Map(original)
    const skill = entries
      .get('extension/skills/codebook/SKILL.md')
      .toString('utf8')
    replaceFile(
      entries,
      'skills/codebook/SKILL.md',
      Buffer.from(skill.replaceAll('`references/deepwiki.md`', written)),
    )
    const path = await writeArchive(entries, archiveName)
    // Act / Assert
    await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
      message:
        'Bundled skill entry writes references/ other than at the start of a backticked reference name: skills/codebook/SKILL.md',
    })
  })
}

// Value: protects=a reference name the entry writes in Markdown emphasis, which a chat reads as a path to open, is compared like any other: a `references/` right after the `_` that opens emphasis counts, so a name outside backticks is refused; fails_when=a VSIX whose SKILL.md (hash consistent) writes _references/missing.md_, a file the package lacks, passes the package check unchecked, or the refusal is not the fixed sentence that names the entry; why_new=Cycle 0169 final-range Codex check (P2-9: an `_` before references/ hid it from the count); seam=a real ZIP read by readVsixEntries; no_claim=how a chat reads emphasis
test('a VSIX whose SKILL.md writes _references/missing.md_ in Markdown emphasis is rejected as an entry that writes references/ outside a backticked name', async () => {
  // Arrange
  const entries = new Map(original)
  const skill = entries
    .get('extension/skills/codebook/SKILL.md')
    .toString('utf8')
  replaceFile(
    entries,
    'skills/codebook/SKILL.md',
    Buffer.from(`${skill}\nSee _references/missing.md_ for more.\n`),
  )
  const path = await writeArchive(entries, 'loose-reference-emphasis')
  // Act / Assert
  await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
    message:
      'Bundled skill entry writes references/ other than at the start of a backticked reference name: skills/codebook/SKILL.md',
  })
})

// Value: protects=a SKILL.md sentence may name a path that holds references/ inside a longer word or folder name or deeper in a path, and the package check still ships it; fails_when=a VSIX whose SKILL.md (hash consistent) writes `src/preferences/theme.ts`, ~/Library/Preferences/, `src/cross-references/api.md` or `docs/references/api.md` is refused as an entry that writes references/ outside a backticked name; why_new=Cycle 0169 /gstack-ship pass 3 (Codex P2-10, specialist 1: every substring references/ was counted, so preferences/ refused the package), and the final-range Codex check (P2-9: a `-` before references/ still counted it); seam=a real ZIP read by readVsixEntries; no_claim=that the plain references/deepwiki.md is still refused (the test above holds that)
for (const [label, written, archiveName] of [
  [
    'a longer word inside backticks',
    '`src/preferences/theme.ts`',
    'entry-preferences-backticked',
  ],
  [
    'a longer word outside backticks',
    '~/Library/Preferences/',
    'entry-preferences-plain',
  ],
  [
    'a hyphenated folder name',
    '`src/cross-references/api.md`',
    'entry-cross-references',
  ],
  [
    'a folder deeper in a path',
    '`docs/references/api.md`',
    'entry-references-deeper',
  ],
]) {
  test(`a VSIX whose SKILL.md writes ${written} (${label}) passes the package check`, async () => {
    // Arrange
    const entries = new Map(original)
    const skill = entries
      .get('extension/skills/codebook/SKILL.md')
      .toString('utf8')
    replaceFile(
      entries,
      'skills/codebook/SKILL.md',
      Buffer.from(
        `${skill}\nA learner's settings may sit in ${written}; that is project text.\n`,
      ),
    )
    const path = await writeArchive(entries, archiveName)
    // Act / Assert
    await assert.doesNotReject(
      verifyPackageContent(await readVsixEntries(path)),
    )
  })
}

// Value: protects=no file of the bundled skill carries a session's endpoint in the forms Codebook itself meets: an IPv6 loopback host or a WebSocket URL (a debugger's or dev server's); fails_when=a VSIX whose references/browser-and-server-runs.md (hash consistent) holds http://[::1]:5173/, ws://127.0.0.1:9229/… or wss://… passes the package check, or the refusal does not name the file; why_new=Cycle 0169 /gstack-ship pass 1 (Codex P2: these forms passed the scan); seam=a real ZIP read by readVsixEntries; no_claim=endpoint forms the pattern does not describe
for (const [label, archiveName, line] of [
  [
    'an IPv6 loopback host',
    'reference-ipv6-loopback',
    'Open http://[::1]:5173/ to see the page.',
  ],
  [
    'a ws:// URL',
    'reference-ws-url',
    'Attach to ws://127.0.0.1:9229/dummy-inspector-session first.',
  ],
  [
    'a wss:// URL',
    'reference-wss-url',
    'Connect to wss://devtools.example.test/session first.',
  ],
]) {
  test(`a VSIX whose reference holds ${label} is rejected, naming the reference`, async () => {
    // Arrange
    const entries = new Map(original)
    const reference = entries
      .get('extension/skills/codebook/references/browser-and-server-runs.md')
      .toString('utf8')
    replaceFile(
      entries,
      'skills/codebook/references/browser-and-server-runs.md',
      Buffer.from(`${reference}\n${line}\n`),
    )
    const path = await writeArchive(entries, archiveName)
    // Act / Assert
    await assert.rejects(
      verifyPackageContent(await readVsixEntries(path)),
      /Bundled skill contains connection-like or temporary identity material: skills\/codebook\/references\/browser-and-server-runs\.md/,
    )
  })
}

// Value: protects=no file of the bundled skill carries a browser session's cookie in the header forms an HTTP capture holds: a request's Cookie:, a response's Set-Cookie:, in any letter case (HTTP/2 writes header names in lower case), in a reference or the entry; the refusal is the fixed sentence that names the file and the kind only, so the cookie never reaches the CI log; fails_when=a VSIX whose skill file (hash consistent) holds such a header with a value passes the package check, or the refusal is not that exact sentence; why_new=Cycle 0169 final-range CodeRabbit CLI pass (major, CWE-312: the connection pattern had no cookie header); seam=a real ZIP read by readVsixEntries; no_claim=a cookie written outside a header line (a bare name=value pair)
for (const [label, file, line, archiveName, message] of [
  [
    'a Cookie: header',
    'skills/codebook/references/browser-and-server-runs.md',
    'Cookie: sid=dummy',
    'reference-cookie-header',
    'Bundled skill contains connection-like or temporary identity material: skills/codebook/references/browser-and-server-runs.md',
  ],
  [
    'a Set-Cookie: header',
    'skills/codebook/references/browser-and-server-runs.md',
    'Set-Cookie: sid=dummy; HttpOnly',
    'reference-set-cookie-header',
    'Bundled skill contains connection-like or temporary identity material: skills/codebook/references/browser-and-server-runs.md',
  ],
  [
    'a lower-case cookie: header',
    'skills/codebook/SKILL.md',
    'cookie: sid=dummy',
    'entry-lower-case-cookie-header',
    'Bundled skill contains connection-like or temporary identity material: skills/codebook/SKILL.md',
  ],
]) {
  test(`a VSIX whose ${file} holds ${label} with a value is rejected, naming the file and the kind only`, async () => {
    // Arrange
    const entries = new Map(original)
    const content = entries.get(`extension/${file}`).toString('utf8')
    replaceFile(entries, file, Buffer.from(`${content}\n${line}\n`))
    const path = await writeArchive(entries, archiveName)
    // Act / Assert
    await assert.rejects(verifyPackageContent(await readVsixEntries(path)), {
      message,
    })
  })
}

test('an archive whose chat contribution points outside its bundled skill is rejected', async () => {
  // Arrange
  const entries = new Map(original),
    extension = JSON.parse(entries.get('extension/package.json'))
  extension.contributes.chatSkills = [{ path: './skills/other/SKILL.md' }]
  replaceFile(entries, 'package.json', Buffer.from(JSON.stringify(extension)))
  const path = await writeArchive(entries, 'wrong-skill-reference')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /Missing package file|registration differs/,
  )
})

test('removing the icon from both archive and self-declared inventory still violates the package contract', async () => {
  // Arrange
  const entries = new Map(original),
    manifest = JSON.parse(entries.get('extension/package-manifest.json'))
  entries.delete('extension/src/assets/book.svg')
  delete manifest.files['src/assets/book.svg']
  replaceFile(
    entries,
    'package-manifest.json',
    Buffer.from(JSON.stringify(manifest)),
  )
  const path = await writeArchive(entries, 'self-consistent-missing-icon')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /allowed files/,
  )
})

for (const file of ['dist/extension.js']) {
  test(`modified ${file} fails the recorded byte contract`, async () => {
    // Arrange
    const entries = new Map(original)
    entries.set(`extension/${file}`, Buffer.from('modified bytes'))
    const path = await writeArchive(
      entries,
      `changed-${file.replaceAll('/', '-')}`,
    )
    // Act / Assert
    await assert.rejects(
      verifyPackageContent(await readVsixEntries(path)),
      /Package (size|hash) mismatch/,
    )
  })
}

test('an unexpected connection descriptor is rejected even when the other package files are valid', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set('extension/connection.json', Buffer.from('private dummy data'))
  const path = await writeArchive(entries, 'extra-descriptor')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /missing or extra entries/,
  )
})

// Value: protects=the dependency notices of the VSIX: an archive without the license text of a bundled dependency its manifest lists is refused, naming the missing file, instead of shipping without that notice; fails_when=the package check passes an archive whose listed notice is missing, or names no file; the case itself fails with "Missing expected rejection" when it deletes a notice the archive does not hold, so it names ws 8.23.4, the release the lockfile pins, and a ws update changes both of its paths; why_new=Cycle 0155 dependency step (ws 8.23.0 to 8.23.1: the 8.23.0 path deleted nothing, so the check had nothing to refuse); seam=verifyPackageContent on the real VSIX's entries with one notice removed; no_claim=that the notice holds ws's license text
test('a missing dependency license is rejected instead of silently dropping its notice', async () => {
  // Arrange
  const entries = new Map(original)
  entries.delete('extension/notices/ws8.23.4/LICENSE')
  const path = await writeArchive(entries, 'missing-notice')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /Missing package file: notices\/ws8.23.4\/LICENSE/,
  )
})

test('metadata cannot claim a different build version even with a matching file hash', async () => {
  // Arrange
  const entries = new Map(original),
    build = JSON.parse(entries.get('extension/dist/build.json'))
  build.extensionVersion = '99.0.0'
  replaceFile(entries, 'dist/build.json', Buffer.from(JSON.stringify(build)))
  const path = await writeArchive(entries, 'wrong-build-version')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /Build version mismatch/,
  )
})

test('a VSIX wrapper with a different publisher is rejected', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set(
    'extension.vsixmanifest',
    Buffer.from(
      entries
        .get('extension.vsixmanifest')
        .toString('utf8')
        .replace('Publisher="laststance"', 'Publisher="someone-else"'),
    ),
  )
  const path = await writeArchive(entries, 'wrong-wrapper')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /VSIX publisher mismatch/,
  )
})

test('an unresolved runtime package cannot be added to the allowed native externals', async () => {
  // Arrange
  const entries = new Map(original),
    manifest = JSON.parse(entries.get('extension/package-manifest.json'))
  manifest.externals.push('missing-runtime-package')
  replaceFile(
    entries,
    'package-manifest.json',
    Buffer.from(JSON.stringify(manifest)),
  )
  const path = await writeArchive(entries, 'bad-external')
  // Act / Assert
  await assert.rejects(
    verifyPackageContent(await readVsixEntries(path)),
    /Unresolved runtime import/,
  )
})

for (const reference of ['entry', 'icon']) {
  test(`a manifest ${reference} must resolve to a shipped file independently of inventory hashes`, async () => {
    // Arrange
    const entries = new Map(original),
      manifest = JSON.parse(entries.get('extension/package.json'))
    if (reference === 'entry') manifest.main = './dist/missing.js'
    else
      manifest.contributes.viewsContainers.activitybar[0].icon =
        'src/assets/missing.svg'
    replaceFile(entries, 'package.json', Buffer.from(JSON.stringify(manifest)))
    const path = await writeArchive(entries, `missing-${reference}-reference`)
    // Act / Assert
    await assert.rejects(
      verifyPackageContent(await readVsixEntries(path)),
      /Missing package file/,
    )
  })
}

test('ZIP symlinks are rejected before their contents can be extracted', async () => {
  // Arrange
  const path = await writeArchive(original, 'symlink-entry', {
    'extension/src/assets/book.svg': { mode: 0o120777 },
  })
  // Act / Assert
  await assert.rejects(readVsixEntries(path), /Unsafe archive entry/)
})

test('case-colliding ZIP names cannot overwrite a file on a case-insensitive installation', async () => {
  // Arrange
  const entries = new Map(original)
  entries.set('extension/Readme.md', Buffer.from('collision'))
  const path = await writeArchive(entries, 'case-collision')
  // Act / Assert
  await assert.rejects(readVsixEntries(path), /Duplicate archive entry/)
})

for (const unsafe of ['../escape', 'zz\\escape']) {
  test(`unsafe archive path ${JSON.stringify(unsafe)} is rejected by the real ZIP reader`, async () => {
    // Arrange: corrupt equal-length fixture name bytes; this is not a ZIP parser or production writer.
    const path = await writeArchive(
      new Map([['zz/escape', Buffer.from('fixture')]]),
      `unsafe-${unsafe.startsWith('..') ? 'parent' : 'slash'}`,
    )
    const content = await readFile(path),
      needle = Buffer.from('zz/escape')
    let offset = content.indexOf(needle)
    while (offset !== -1) {
      Buffer.from(unsafe).copy(content, offset)
      offset = content.indexOf(needle, offset + needle.length)
    }
    await writeFile(path, content)
    // Act / Assert
    await assert.rejects(
      readVsixEntries(path),
      /invalid relative path|invalid characters|Unsafe archive entry/,
    )
  })
}

test('a truncated VSIX fails clearly instead of passing a partial inventory', async () => {
  // Arrange
  const path = join(directory, 'truncated.vsix')
  await writeFile(path, (await readFile(artifact)).subarray(0, 100))
  // Act / Assert
  await assert.rejects(
    readVsixEntries(path),
    /end of central directory|End of central directory/,
  )
})
