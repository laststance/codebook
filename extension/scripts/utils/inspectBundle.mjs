import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import { COMPILED_DIRECTORIES } from './packageConstants.mjs'

/** What each file is that a Jest or Mocha test run loads into the learner's Node. */
const PACKAGE_TEST_RUNNER_PRELOADS = {
  'jestTestBootstrap.js': 'Jest test bootstrap',
  'mochaTestBootstrap.js': 'Mocha test bootstrap',
  'mochaCommandProbe.js': 'Mocha command probe',
}

/** Combines per-bundle captured input ledgers and fails if any shared input changed bytes between bundle passes. */
function mergeCapturedInputs(capturedInputs) {
  if (!Array.isArray(capturedInputs)) return capturedInputs
  const merged = new Map()
  for (const ledger of capturedInputs)
    for (const [canonical, bytes] of ledger) {
      const existing = merged.get(canonical)
      if (existing && !existing.equals(bytes))
        throw new Error(
          `Bundle input changed between bundle passes: ${canonical}`,
        )
      merged.set(canonical, bytes)
    }
  return merged
}

/** Inventories actual emitted inputs, bundled dependency notices and native externals before a VSIX can be staged. @example await inspectBundle(metafile, repository, capturedInputs) */
export async function inspectBundle(metafile, repository, capturedInputs) {
  const verifiedInputs = mergeCapturedInputs(capturedInputs)
  const outputs = Object.values(metafile.outputs)
  // Seventeen entries: the extension host bundle, the Cursor, Devin and Claude Code MCP bridges, the Wiki page worker, the Vite launcher, the Bun inspector bootstrap, the Bun script ESM bootstrap, the Bun test bootstrap, the Node-native test bootstrap and NDJSON reporter, the Jest and Mocha test bootstraps and the Mocha command probe, the node request-context preload, the baseline switch and the reading of source files the Wiki publisher loads.
  if (outputs.length < 1 || outputs.length > 17)
    throw new Error('Unexpected JavaScript bundle count.')
  const imports = outputs.flatMap((output) => output.imports)
  const externals = [...new Set(imports.map((value) => value.path))].sort()
  if (
    imports.some(
      (value) =>
        !value.external || (value.path !== 'vscode' && !isBuiltin(value.path)),
    )
  )
    throw new Error('Bundle contains an unresolved non-native import.')
  // The standalone Cursor bridge runs in Node, where the extension host's vscode module does not exist.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'cursorMcpBridge.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Cursor MCP bridge contains an editor-only import.')
  // The standalone Devin bridge runs in Node as well, with no editor module.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'devinMcpBridge.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Devin MCP bridge contains an editor-only import.')
  // The standalone Claude Code bridge runs in Node as well, with no editor module.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'claudeMcpBridge.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Claude Code MCP bridge contains an editor-only import.')
  // The Wiki page worker runs on a worker thread, where the extension host's vscode module does not exist either.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'wikiPageWorker.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Wiki page worker contains an editor-only import.')
  // The Vite launcher runs as its own Node process under the run's Node, with no editor module either.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'viteLauncher.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Vite launcher contains an editor-only import.')
  // The Bun inspector bootstrap runs inside the learner's Bun (`bun --preload`), where only Node's built-in modules exist.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'bunInspectorBootstrap.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Bun inspector bootstrap contains a non-built-in import.')
  // The Bun script ESM bootstrap runs inside the learner's Bun (`bun --preload`) as pure static ESM with Node built-in imports only (no CJS `require-call` shims).
  for (const [path, output] of Object.entries(metafile.outputs))
    if (basename(path) === 'bunScriptBootstrap.mjs') {
      if (output.imports.some((value) => !isBuiltin(value.path)))
        throw new Error('Bun script bootstrap contains a non-built-in import.')
      if (output.imports.some((value) => value.kind === 'require-call'))
        throw new Error(
          'Bun script bootstrap contains a CommonJS require shim instead of static ESM imports.',
        )
    }
  // The Bun test bootstrap runs inside the learner's `bun test` (`--preload`), where only Node's built-in modules exist; it reads `bun:test` with `process.getBuiltinModule`, and its one `import()` of it, which only compares the test file's functions, names the module through a constant that the bundle leaves unresolved.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'bunTestBootstrap.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Bun test bootstrap contains a non-built-in import.')
  // The Node-native test bootstrap runs inside the learner's `node --test` (`--import`), where only Node's built-in modules exist.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'nodeNativeTestBootstrap.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error(
        'Node-native test bootstrap contains a non-built-in import.',
      )
  // The Node-native test NDJSON reporter runs inside the learner's `node --test` (`--test-reporter=`), where only Node's built-in modules exist.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'nodeNativeTestReporter.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error(
        'Node-native test reporter contains a non-built-in import.',
      )
  // The Jest and Mocha preloads run inside the learner's Node (`node --require`), where the project's packages exist and Codebook's do not.
  for (const [path, output] of Object.entries(metafile.outputs)) {
    const preload = PACKAGE_TEST_RUNNER_PRELOADS[basename(path)]
    if (preload && output.imports.some((value) => !isBuiltin(value.path)))
      throw new Error(`${preload} contains a non-built-in import.`)
  }
  // The request-context preload runs inside the learner's Node (`node --import`), where only Node's built-in modules exist.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'nodeRequestContext.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error(
        'Node request-context preload contains a non-built-in import.',
      )
  // The baseline switch runs inside the learner's Node too (`node --require`), before every other module, where only Node's built-in modules exist.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'baselineTierOff.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Baseline switch preload contains a non-built-in import.')
  // The reading of source files for figures runs in the learner's Node with the Wiki publisher (`skills/codebook/publish-wiki.mjs`), where neither the editor's module nor the extension's dependencies exist.
  for (const [path, output] of Object.entries(metafile.outputs))
    if (
      basename(path) === 'wikiFigureSource.js' &&
      output.imports.some((value) => !isBuiltin(value.path))
    )
      throw new Error('Wiki figure source contains a non-built-in import.')
  const root = await realpath(repository),
    packages = new Map(),
    inputs = [],
    noticeFiles = new Map()
  for (const input of Object.keys(metafile.inputs).sort()) {
    const absolute = await realpath(resolve(root, input)),
      bytes = verifiedInputs.get(absolute)
    if (
      !bytes ||
      bytes.length !== metafile.inputs[input].bytes ||
      !bytes.equals(await readFile(absolute))
    )
      throw new Error(`Bundle input changed or was not captured: ${input}`)
    const local = relative(root, absolute).split(sep).join('/')
    // External workspace code must never be mistaken for a shipped third-party dependency.
    if (local.startsWith('../'))
      throw new Error(`Bundle input escapes the extension repository: ${input}`)
    let path = local
    if (local.includes('/node_modules/') || local.startsWith('node_modules/')) {
      let owner = dirname(absolute),
        manifest
      while (true) {
        const candidate = await readFile(
          join(owner, 'package.json'),
          'utf8',
        ).catch((error) => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
        manifest = candidate === undefined ? undefined : JSON.parse(candidate)
        if (manifest?.name && manifest?.version) break
        const parent = dirname(owner)
        if (parent === owner)
          throw new Error(`Dependency owner not found: ${input}`)
        owner = parent
      }
      const identity = `${manifest.name}@${manifest.version}`
      if (!packages.has(identity)) {
        const license = manifest.license
        if (typeof license !== 'string' || !license)
          throw new Error(`Dependency license missing: ${identity}`)
        const notices = []
        for (const name of (await readdir(owner))
          .filter((name) =>
            /^(licen[cs]e|copying|notice|third.?party.?notices)([.-]|$)/i.test(
              name,
            ),
          )
          .sort()) {
          const source = join(owner, name)
          if (!(await lstat(source)).isFile())
            throw new Error(
              `Dependency notice is not a regular file: ${identity}/${name}`,
            )
          const content = await readFile(source)
          const file = `notices/${identity.replaceAll('@', '').replaceAll('/', '__')}/${name}`
          if (noticeFiles.has(file))
            throw new Error(`Duplicate notice destination: ${file}`)
          noticeFiles.set(file, content)
          notices.push({
            file,
            sourcePath: name,
            sha256: createHash('sha256').update(content).digest('hex'),
          })
        }
        if (!notices.length)
          throw new Error(`Dependency notice missing: ${identity}`)
        packages.set(identity, {
          name: manifest.name,
          version: manifest.version,
          license,
          notices,
        })
      }
      path = `dependency:${identity}/${relative(owner, absolute).split(sep).join('/')}`
    } else {
      if (
        !COMPILED_DIRECTORIES.some((directory) =>
          local.startsWith(`${directory}/`),
        )
      )
        throw new Error(`Unexpected bundle source: ${input}`)
      // A transitive development import must not enter the single shipped runtime bundle.
      if (
        local
          .split('/')
          .some((part) =>
            ['tests', 'fixtures', 'fixture', 'demo', 'experiments'].includes(
              part,
            ),
          ) ||
        [
          'extension/dist/client.js',
          'extension/dist/nativeRepositoryBootstrap.js',
          'extension/dist/nativeNodeTestBootstrap.js',
        ].includes(local)
      )
        throw new Error(`Development-only bundle source: ${input}`)
    }
    inputs.push({
      path,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
  }
  const dependencies = [...packages.values()].sort((left, right) =>
    `${left.name}@${left.version}`.localeCompare(
      `${right.name}@${right.version}`,
    ),
  )
  for (const name of ['@modelcontextprotocol/sdk', 'zod', 'ws'])
    if (!dependencies.some((value) => value.name === name))
      throw new Error(`Required bundled dependency missing: ${name}`)
  return { inputs, dependencies, externals, noticeFiles }
}
