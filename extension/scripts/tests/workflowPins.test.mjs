import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

import { runsOnEveryPullRequest } from '../merge-pr.mjs'

import { runCommandsOf } from './utils/runCommandsOf.mjs'

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))

/**
 * The command-line forms that install a package or a download named on the line itself, which pins a version at most and never the bytes: `npm install`, `npm i`, `npm exec`, `npx`, `pnpm add`, `pnpm dlx`, `yarn add`, `yarn dlx`, `yarn global`, `pip install`, `pipx install`, `pipx run`, `corepack prepare`, `corepack use`, and a download piped into a shell (`curl … | sh`).
 * An install from a lockfile (`npm ci`, `pnpm install --frozen-lockfile`) names no package and is not one of them. What an action installs from its inputs (Node from `.node-version`) is outside this list: an action is pinned by its commit instead.
 */
const INSTALL_NAMED_ON_THE_COMMAND_LINE =
  /\bnpm (?:install|i|exec)\b|\bnpx\b|\bpnpm (?:add|dlx)\b|\byarn (?:add|dlx|global)\b|\bpip3? install\b|\bpipx (?:install|run)\b|\bcorepack (?:prepare|use)\b|\b(?:curl|wget)\b.*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/

/**
 * Reads one file of the repository as text, for the pins below that compare workflow and manifest content.
 * @param path - The file's path from the repository root.
 * @param root - The folder the path starts at; the repository unless a test of these helpers hands a folder of its own.
 * @returns The file's text.
 * @example
 * await repositoryText('.node-version') // => '24.22.1\n'
 */
function repositoryText(path, root = repositoryRoot) {
  return readFile(join(root, path), 'utf8')
}

/**
 * Reads what `pnpm-workspace.yaml` says of pnpm's wait before it installs a newly published version, with each key found in every form YAML gives a key at the top level: bare, in single or double quotes, and with spaces before its colon.
 * @param workspace - The file's text.
 * @returns `exempts`: whether a `minimumReleaseAgeExclude` key stands; `waitMinutes`: undefined without a `minimumReleaseAge` key, its value when that is a plain number of minutes (a comment allowed after it), and `NaN` for any other value, quotes or text included (Cycle 0047 row 243).
 * @example
 * pnpmReleaseWaitOf("'minimumReleaseAge' : 60 # an hour\n") // => { exempts: false, waitMinutes: 60 }
 */
function pnpmReleaseWaitOf(workspace) {
  const exempts = /^(['"]?)minimumReleaseAgeExclude\1[ \t]*:/m.test(workspace)
  const waitText = /^(['"]?)minimumReleaseAge\1[ \t]*:(.*)$/m.exec(
    workspace,
  )?.[2]
  const plainMinutes =
    waitText === undefined
      ? undefined
      : /^\s*(\d+)\s*(?:#.*)?$/.exec(waitText)?.[1]
  return {
    exempts,
    waitMinutes:
      waitText === undefined ? undefined : Number(plainMinutes ?? Number.NaN),
  }
}

/**
 * Reads every workflow and every composite action of the repository, written as `.yml` or as `.yaml`, so a pin also holds for a job added later under either extension.
 * @param root - The folder that holds `.github`; the repository unless a test of these helpers hands a folder of its own.
 * @returns One entry per file: its path from the root and its text, the actions first, each group sorted by name.
 * @example
 * await ciDefinitions() // => [{ path: '.github/actions/prepare/action.yml', text: 'name: Prepare…' }, …]
 */
async function ciDefinitions(root = repositoryRoot) {
  const workflows = (await readdir(join(root, '.github/workflows')))
    .filter((name) => /\.ya?ml$/.test(name))
    .toSorted()
    .map((name) => `.github/workflows/${name}`)
  const actions = []
  // An action is the definition file of its folder, under either extension.
  for (const folder of (
    await readdir(join(root, '.github/actions'))
  ).toSorted())
    for (const name of await readdir(join(root, '.github/actions', folder)))
      if (/^action\.ya?ml$/.test(name))
        actions.push(`.github/actions/${folder}/${name}`)
  return Promise.all(
    [...actions, ...workflows].map(async (path) => ({
      path,
      text: await repositoryText(path, root),
    })),
  )
}

/**
 * Cuts one named step out of a workflow, so a pin can state the whole step as the lines a reader sees.
 * @param workflow - The workflow's text.
 * @param name - The step's `name`.
 * @returns The step's lines without indentation, from its name to the line before the next step; empty when no step has that name.
 * @example
 * stepLines(workflow, 'Install the video encoder') // => ['- name: Install the video encoder', 'run: playwright-cli install-browser ffmpeg']
 */
function stepLines(workflow, name) {
  const lines = workflow.split('\n').map((line) => line.trim())
  const first = lines.indexOf(`- name: ${name}`)
  if (first === -1) return []
  const next = lines.findIndex(
    (line, index) => index > first && (line === '' || line.startsWith('- ')),
  )
  return lines.slice(first, next === -1 ? undefined : next)
}

/**
 * The browser checks that were retired: the script's file name, and for each of its cases the place that checks it now.
 * A browser check (`*-qa.mjs`) stays in `extension/scripts` only while a workflow runs it: outside every workflow nothing notices when it stops passing, or stops starting. One that leaves its workflow is named here, case by case, in the change that takes it out.
 * None is retired at present: Cycle 0046 row 333 found three checks outside every workflow, two of which could not start any more, and brought all three back into the Reader DOM job.
 */
const RETIRED_BROWSER_CHECKS = new Map()

/**
 * Lists the browser checks of `extension/scripts` that no workflow runs and no list of retired checks names, for the pin that keeps every such check in a job.
 * A check counts as run when a command of a workflow or of a composite action names its file as one of its words; a comment or a step's name does not run it.
 * @param retiredChecks - The retired checks by file name ({@link RETIRED_BROWSER_CHECKS}).
 * @param root - The folder that holds `.github` and `extension`; the repository unless a test of this helper hands a folder of its own.
 * @returns The file names of the checks left out, sorted; empty when every check is run or retired.
 * @example
 * await browserChecksLeftOut(new Map()) // => [] while every `*-qa.mjs` has its step in a workflow
 */
async function browserChecksLeftOut(retiredChecks, root = repositoryRoot) {
  const checks = (await readdir(join(root, 'extension/scripts')))
    .filter((name) => name.endsWith('-qa.mjs'))
    .toSorted()
  const commandWords = (await ciDefinitions(root)).flatMap(({ text }) =>
    runCommandsOf(text).flatMap((command) => command.split(/\s+/)),
  )
  return checks.filter(
    (name) =>
      !retiredChecks.has(name) &&
      !commandWords.some(
        (word) =>
          word === `extension/scripts/${name}` || word === `scripts/${name}`,
      ),
  )
}

/**
 * Lists the path filters of a workflow's triggers, one list per `paths` key, so a pin can compare what starts a job with what the job runs.
 * A list written once under a YAML anchor (`paths: &name`) and reused by its alias (`paths: *name`) is returned for both keys.
 * @param workflow - The workflow's text.
 * @returns The entries of every `paths` list in file order; empty when no trigger is filtered. An alias of an anchor the text does not define gives an empty list.
 * @example
 * pathFiltersOf('on:\n  push:\n    paths:\n      - a.ts\n      - b.ts\n') // => [['a.ts', 'b.ts']]
 * pathFiltersOf('on:\n  push:\n    paths: &both\n      - a.ts\n  pull_request:\n    paths: *both\n') // => [['a.ts'], ['a.ts']]
 */
function pathFiltersOf(workflow) {
  const lines = workflow.split('\n'),
    filters = [],
    anchored = new Map()
  for (let index = 0; index < lines.length; index += 1) {
    const key = /^paths:(?: ([&*])(\S+))?$/.exec(lines[index].trim())
    if (!key) continue
    const [, mark, name] = key
    // An alias repeats the list its anchor named earlier in the file.
    if (mark === '*') {
      filters.push([...(anchored.get(name) ?? [])])
      continue
    }
    const entries = []
    // The list ends at the first line that is not one of its entries.
    while (lines[index + 1]?.trim().startsWith('- ')) {
      index += 1
      entries.push(lines[index].trim().slice('- '.length))
    }
    if (mark === '&') anchored.set(name, entries)
    filters.push(entries)
  }
  return filters
}

/**
 * Takes the comments out of a TypeScript source and leaves every other character where it was, so {@link loadedPathsOf} does not read an import that a comment or a docstring only quotes as a load.
 *
 * The TypeScript parser says where the comments are: they stand in the space before a token (a docstring before the first token of its declaration), so two slashes inside a string, a template or a regular expression start no comment. A comment's characters become spaces and its line breaks stay.
 *
 * @param source - The source's text.
 * @returns The text with the same length and the same lines, without its line comments, block comments and docstrings.
 * @example
 * withoutComments("import './setup' // import './old'\n") // => "import './setup'                  \n"
 */
function withoutComments(source) {
  const file = ts.createSourceFile(
    'source.ts',
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  )
  const characters = source.split('')
  const blankBefore = (node) => {
    const parts = node.getChildren(file)
    if (parts.length > 0) return parts.forEach(blankBefore)
    // Before a token, from the end of the one before it, stand only white space and comments.
    const tokenStart = node.getStart(file)
    for (let index = node.pos; index < tokenStart; index += 1)
      if (characters[index] !== '\n') characters[index] = ' '
  }
  blankBefore(file)
  return characters.join('')
}

/**
 * Names the way a call loads a file by a path, for {@link unreadableLoadsOf}: a dynamic `import(…)`, `require(…)`, `require.resolve(…)`, or a path built from `__dirname` with `resolve` or `join`, called bare or as a method (`path.join`).
 * @param call - A call expression of the source.
 * @returns `import`, `require`, `require.resolve` or `__dirname`; `undefined` for every other call.
 * @example
 * loadFormOf(callOf("require.resolve('../utils/lock')")) // => 'require.resolve'
 * loadFormOf(callOf("readFile('notes.md')"))             // => undefined
 */
function loadFormOf(call) {
  const callee = call.expression
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return 'import'
  if (ts.isIdentifier(callee) && callee.text === 'require') return 'require'
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'require' &&
    callee.name.text === 'resolve'
  )
    return 'require.resolve'
  // `join(__dirname, …)` and `path.join(__dirname, …)` alike, as the pattern of compiled modules in loadedPathsOf matches both.
  let name
  if (ts.isPropertyAccessExpression(callee)) name = callee.name.text
  else if (ts.isIdentifier(callee)) name = callee.text
  const [base] = call.arguments
  return name !== undefined &&
    ['resolve', 'join'].includes(name) &&
    base !== undefined &&
    ts.isIdentifier(base) &&
    base.text === '__dirname'
    ? '__dirname'
    : undefined
}

/**
 * Says whether {@link loadedPathsOf} can read the path of a call that loads a file, for {@link unreadableLoadsOf}.
 * @param form - What {@link loadFormOf} named.
 * @param call - The call expression.
 * @returns
 * - `import`, `require`, `require.resolve`: `true` when the path is one string in single or double quotes
 * - `__dirname`: `true` when every part after `__dirname` is such a string, and when the last part is such a string that names no `.js` module: a document or a folder below a folder named by a variable is data the test reads
 * - `false` for a template literal, a variable and any other expression in the path
 * @example
 * isReadableLoad('import', callOf('import(`../utils/${name}`)'))                // => false
 * isReadableLoad('__dirname', callOf("join(__dirname, folder, 'README.md')"))   // => true
 * isReadableLoad('__dirname', callOf("join(__dirname, folder, 'lock.js')"))     // => false
 */
function isReadableLoad(form, call) {
  const [first, ...parts] = call.arguments
  if (form !== '__dirname')
    return first !== undefined && ts.isStringLiteral(first)
  if (parts.every((part) => ts.isStringLiteral(part))) return true
  const last = parts.at(-1)
  return ts.isStringLiteral(last) && !last.text.endsWith('.js')
}

/**
 * Lists the loads of a TypeScript source whose path {@link loadedPathsOf} cannot read, so that the closure of a test file fails by name instead of leaving the loaded file out of a path filter unseen.
 * The source is read by the TypeScript parser, so a comment holds no load. A load written inside a string (a script a test hands a process as text) is not looked at here.
 * @param source - The source's text.
 * @returns One entry per such load in file order: its one-based line and its text on one line; empty when every load is written with a path {@link loadedPathsOf} reads.
 * @example
 * unreadableLoadsOf("const lock = await import(`../utils/${name}`)\n") // => [{ line: 1, text: 'import(`../utils/${name}`)' }]
 * unreadableLoadsOf("const lock = await import('../utils/lock')\n")    // => []
 */
function unreadableLoadsOf(source) {
  const file = ts.createSourceFile(
    'source.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const unreadable = []
  const visit = (node) => {
    const form = ts.isCallExpression(node) ? loadFormOf(node) : undefined
    if (form !== undefined && !isReadableLoad(form, node))
      unreadable.push({
        line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        text: node.getText(file).replace(/\s+/g, ' '),
      })
    ts.forEachChild(node, visit)
  }
  visit(file)
  return unreadable
}

/**
 * Lists the files a TypeScript source loads by a relative path, so the closure of a test file leaves none of them out; called by {@link sourcesLoadedBy} for every TypeScript file of a closure.
 *
 * The forms it reads: `from '…'` (also of `import type` and of `export`), a side-effect `import '…'`, `import('…')`, `require('…')`, `require.resolve('…')`, and a compiled module named from `__dirname` (`loadModule(resolve(__dirname, '../x.js'), …)`, `join(__dirname, 'utils', 'x.js')`), each with its path as one string in single or double quotes. A `__dirname` path that is no `.js` module (a document, a manifest, a folder) is data the test reads and is not listed. A package or a Node module is not part of a path filter.
 * A load whose path it cannot read (a template literal, a variable or another expression in `import()`, `require()`, `require.resolve()` or after `__dirname`) fails by name ({@link unreadableLoadsOf}): the file it names would stay outside the path filter unseen.
 *
 * A comment is not read ({@link withoutComments}): an import that a docstring's example quotes loads nothing, and would widen a path filter unseen. A string is read like code, because a test can hand a process its script as text; a quoted import there widens the filter, or fails the pin by name when it names no file.
 *
 * @param source - The source's text.
 * @param path - The source's path, for the failure's sentence.
 * @returns The paths as written, relative to the source's folder: the specifiers first, then the compiled modules.
 * @throws When the source loads a file by a path this function cannot read, with the source's path, the line and the load's text.
 * @example
 * loadedPathsOf("import './setup'\nconst lock = require('../utils/lock') // not require('../utils/old')\n", 'src/tests/lock.test.ts') // => ['./setup', '../utils/lock']
 * loadedPathsOf('const lock = await import(`../utils/${name}`)\n', 'src/tests/lock.test.ts')
 * // throws "src/tests/lock.test.ts:1 loads a file by a path this pin cannot read: import(`../utils/${name}`). …"
 */
function loadedPathsOf(source, path) {
  const [unreadable] = unreadableLoadsOf(source)
  if (unreadable)
    throw new Error(
      `${path}:${unreadable.line} loads a file by a path this pin cannot read: ${unreadable.text}. Write the path as one string in quotes, so that the path filter can name the file.`,
    )
  const code = withoutComments(source)
  const relativePath = `['"](\\.{1,2}/[^'"]+)['"]`
  const specifiers = [
    new RegExp(`\\bfrom\\s*${relativePath}`, 'g'),
    new RegExp(`\\bimport\\s*${relativePath}`, 'g'),
    new RegExp(
      `\\b(?:import|require(?:\\.resolve)?)\\(\\s*${relativePath}`,
      'g',
    ),
  ].flatMap((form) => [...code.matchAll(form)].map((match) => match[1]))
  const compiledModules = [
    ...code.matchAll(
      /\b(?:resolve|join)\(\s*__dirname((?:\s*,\s*['"][^'"]+['"])+)\s*,?\s*\)/g,
    ),
  ]
    // The path may be written in parts: join(__dirname, 'utils', 'x.js').
    .map(([, parts]) =>
      posix.join(
        ...[...parts.matchAll(/['"]([^'"]+)['"]/g)].map((part) => part[1]),
      ),
    )
    .filter((path) => path.endsWith('.js'))
  return [...specifiers, ...compiledModules]
}

/**
 * Names the repository file a loaded path stands for, for {@link sourcesLoadedBy}: a compiled `.js` module is its `.ts` source, a path with an extension is that file, and a bare specifier is `<path>.ts` or the `index.ts` of that folder.
 * @param path - The source that loads, as a path from the root.
 * @param loadedPath - What it loads, as {@link loadedPathsOf} lists it.
 * @param root - The folder both paths start at.
 * @returns The loaded file's path from the root, with forward slashes.
 * @throws When no such file exists, so a source the closure cannot follow fails the pin instead of staying outside the filter unseen.
 * @example
 * await sourceNamedBy('extension/src/tests/a.test.ts', '../utils/lock.js', repositoryRoot) // => 'extension/src/utils/lock.ts'
 */
async function sourceNamedBy(path, loadedPath, root) {
  const target = posix.join(dirname(path), loadedPath)
  let candidates = [`${target}.ts`, `${target}/index.ts`]
  if (target.endsWith('.js'))
    candidates = [`${target.slice(0, -'.js'.length)}.ts`]
  else if (/\.(?:json|mjs|ts)$/.test(target)) candidates = [target]
  for (const candidate of candidates) {
    const isFile = await stat(join(root, candidate)).then(
      (entry) => entry.isFile(),
      () => false,
    )
    if (isFile) return candidate
  }
  throw new Error(
    `${path} loads '${loadedPath}', which names no source file (looked for ${candidates.join(', ')}).`,
  )
}

/**
 * Lists the sources a set of test files loads, directly and through the files those load, so a path filter can be compared with the files whose change can alter the tests' result.
 * @param entries - The test files, as paths from the root.
 * @param root - The folder the paths start at; the repository unless a test of these helpers hands a folder of its own.
 * @returns The entries and every file they load by a relative path ({@link loadedPathsOf}), as sorted paths from the root with forward slashes.
 * @throws When a loaded path names no file ({@link sourceNamedBy}), and when a file of the closure loads by a path that cannot be read ({@link loadedPathsOf}).
 * @example
 * await sourcesLoadedBy(['extension/src/tests/isProcessGone.test.ts'])
 * // => ['extension/src/tests/isProcessGone.test.ts', 'extension/src/utils/isProcessGone.ts', 'extension/src/utils/systemErrorCode.ts']
 */
async function sourcesLoadedBy(entries, root = repositoryRoot) {
  const loaded = new Set(),
    waiting = [...entries]
  while (waiting.length > 0) {
    const path = waiting.pop()
    if (loaded.has(path)) continue
    loaded.add(path)
    // A TypeScript source and a script's ES module load further files; a manifest or a document ends the walk.
    if (!/\.(?:ts|mjs)$/.test(path)) continue
    for (const loadedPath of loadedPathsOf(
      await repositoryText(path, root),
      path,
    ))
      waiting.push(await sourceNamedBy(path, loadedPath, root))
  }
  return [...loaded].toSorted()
}

/**
 * Lists the test sources a job runs, taken from its `node --test` commands, so that the Windows pin follows the files the job runs and not a list of its own, which the command can outgrow unseen.
 * The job runs from the folder `extension`: compiled files (`dist/tests/<name>.test.js`), each of which stands for its source, `extension/src/tests/<name>.test.ts`, and script tests (`scripts/tests/<name>.test.mjs`), which are their own source.
 * @param workflow - The workflow's text.
 * @returns The sources in the order the commands name them; empty when the workflow runs no `node --test` command.
 * @throws When an argument of such a command is neither an option that begins with `--`, nor one compiled test file of `dist/tests`, nor one script test of `scripts/tests` (a glob, a folder, a file of another folder): the closure cannot start from it.
 * @example
 * testSourcesRunBy('      - run: node --test dist/tests/isProcessGone.test.js\n') // => ['extension/src/tests/isProcessGone.test.ts']
 * testSourcesRunBy('      - run: node --test scripts/tests/openWithoutFollowing.test.mjs\n') // => ['extension/scripts/tests/openWithoutFollowing.test.mjs']
 */
function testSourcesRunBy(workflow) {
  return (
    runCommandsOf(workflow)
      .filter((command) => /^node --test(?:\s|$)/.test(command))
      .flatMap((command) => command.split(/\s+/).slice(2))
      // An option of the runner (--test-concurrency=1) names no file.
      .filter((argument) => !argument.startsWith('--'))
      .map((argument) => {
        // A script test is its own source.
        if (/^scripts\/tests\/[\w.-]+\.test\.mjs$/.test(argument))
          return `extension/${argument}`
        const name = /^dist\/tests\/([\w.-]+)\.test\.js$/.exec(argument)?.[1]
        if (name === undefined)
          throw new Error(
            `The job runs 'node --test' with '${argument}', which names neither a single compiled test file of dist/tests nor a single script test of scripts/tests, so the pin cannot tell which sources that run loads.`,
          )
        return `extension/src/tests/${name}.test.ts`
      })
  )
}

// protects=`pnpm test:package` runs every script test, as the exact-HEAD gate does by its own list, and package.test.mjs, which builds dist anew, after the others that read it; fails_when=a new script test matches no pattern of the command, one runs twice, or the command names its files in a way Fallow does not read (its health then takes covered code for untested, or its mutation job runs every test for each change); no_claim=what the tests hold
test('the command of the package tests names each script test once by plain patterns, and the package test alone at the end', async () => {
  // Arrange
  const manifest = JSON.parse(await repositoryText('extension/package.json'))
  const extension = join(repositoryRoot, 'extension')
  const [together, alone] = manifest.scripts['test:package'].split(' && ')

  // Act
  const patterns = together.split(' ').filter((word) => word.endsWith('.mjs'))
  const named = patterns.flatMap((pattern) =>
    globSync(pattern, { cwd: extension }),
  )

  // Assert
  assert.match(
    alone,
    /^node --test --test-timeout=\d+ scripts\/tests\/package\.test\.mjs$/,
  )
  assert.doesNotMatch(together, /[$"'!]\(|["'`]/)
  assert.deepEqual(
    [...named, join('scripts/tests', 'package.test.mjs')].sort(),
    globSync('scripts/tests/*.test.mjs', { cwd: extension }).sort(),
  )
})

test('the fast build writes the build metadata once: neither the build:fast script nor the Reader DOM job runs build-metadata.mjs after it', async () => {
  // Arrange
  const manifest = JSON.parse(await repositoryText('extension/package.json'))
  const fastBuild = await repositoryText('extension/scripts/build-fast.mjs')
  const definitions = await ciDefinitions()

  // Act: the fast build loads build-metadata.mjs itself, so no job has a reason to name that script.
  const metadataLoadsOfTheFastBuild = fastBuild.match(
    /await import\('\.\/build-metadata\.mjs'\)/g,
  )
  const metadataRunsOfJobs = definitions.flatMap(({ path, text }) =>
    runCommandsOf(text)
      .filter((command) => command.includes('build-metadata.mjs'))
      .map((command) => `${path}: ${command}`),
  )

  // Assert
  assert.deepEqual(metadataLoadsOfTheFastBuild, [
    "await import('./build-metadata.mjs')",
  ])
  assert.deepEqual(metadataRunsOfJobs, [])
  assert.equal(manifest.scripts['build:fast'], 'node scripts/build-fast.mjs')
})

test('the reader DOM workflow installs playwright-cli from its lockfile, no job installs a package or a download named on its command line, and the build metadata is written once', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/reader-dom.yml')
  const toolManifest = JSON.parse(
    await repositoryText('.github/reader-dom/package.json'),
  )
  const toolLockfile = JSON.parse(
    await repositoryText('.github/reader-dom/package-lock.json'),
  )
  const definitions = await ciDefinitions()

  // Act: a package named on a command line is pinned by its version at most; a lockfile pins the bytes.
  const installsByName = definitions.flatMap(({ path, text }) =>
    runCommandsOf(text)
      .filter((command) => INSTALL_NAMED_ON_THE_COMMAND_LINE.test(command))
      .map((command) => `${path}: ${command}`),
  )
  const packagesWithoutIntegrity = Object.entries(toolLockfile.packages)
    .filter(
      ([path, entry]) => path !== '' && !/^sha512-/.test(entry.integrity ?? ''),
    )
    .map(([path]) => path)
  const builds = runCommandsOf(workflow).filter((command) =>
    command.includes('scripts/build-'),
  )

  // Assert
  assert.deepEqual(installsByName, [])
  assert.deepEqual(
    stepLines(workflow, 'Install playwright-cli from its lockfile'),
    [
      '- name: Install playwright-cli from its lockfile',
      'working-directory: .github/reader-dom',
      'run: |',
      'npm ci --ignore-scripts',
      'echo "$PWD/node_modules/.bin" >> "$GITHUB_PATH"',
    ],
  )
  assert.deepEqual(toolManifest.dependencies, { '@playwright/cli': '0.1.24' })
  assert.deepEqual(Object.keys(toolLockfile.packages), [
    '',
    'node_modules/@playwright/cli',
    'node_modules/playwright',
    'node_modules/playwright-core',
  ])
  assert.equal(
    toolLockfile.packages['node_modules/@playwright/cli'].version,
    '0.1.24',
  )
  assert.deepEqual(packagesWithoutIntegrity, [])
  assert.deepEqual(builds, ['node scripts/build-fast.mjs'])
})

// Value: protects=the measured cases of the Wiki reader's page in CI (the unit suites read the shell's style sheet and never lay a page out); fails_when=the Reader DOM job stops running the Wiki reader's check, or runs it before or into the folder of the Study reader's check, or no longer keeps its report after a failure, or the two checks name the same browser session, so two runs on one machine close each other's browser; why_new=Cycle 0046 row 70; seam=none
test('the Reader DOM job runs the Wiki reader DOM cases after the Study reader’s, into a folder of their own that is kept after a failure, under a browser session of their own', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/reader-dom.yml')
  const wikiCheck = await repositoryText(
    'extension/scripts/wiki-reader-dom-qa.mjs',
  )
  const studyCheck = await repositoryText(
    'extension/scripts/study-bootstrap-qa.mjs',
  )

  // Act: the checks the job runs, in their order; the step that keeps their folders; the session each script names for the browser CLI.
  const checks = runCommandsOf(workflow).filter((command) =>
    command.includes('-qa.mjs'),
  )
  const [keepName, keepCondition, keepAction, ...keepInputs] = stepLines(
    workflow,
    'Keep the DOM reports, screenshots and video after a failure',
  )
  const namedCheckOf = (script) =>
    /\bsession = readerDomSessionName\('([a-z-]+)', mode, output\)/.exec(
      script,
    )?.[1]

  // Assert: the two readers' checks come first; the checks after them have a pin of their own below.
  assert.deepEqual(checks.slice(0, 2), [
    'node extension/scripts/study-bootstrap-qa.mjs verify artifacts/reader-dom',
    'node extension/scripts/wiki-reader-dom-qa.mjs verify artifacts/wiki-reader-dom',
  ])
  assert.deepEqual(stepLines(workflow, 'Run the Wiki reader DOM cases'), [
    '- name: Run the Wiki reader DOM cases',
    "if: ${{ !cancelled() && (steps.study.outcome == 'success' || steps.study.outcome == 'failure') }}",
    'run: node extension/scripts/wiki-reader-dom-qa.mjs verify artifacts/wiki-reader-dom',
  ])
  assert.equal(
    keepName,
    '- name: Keep the DOM reports, screenshots and video after a failure',
  )
  assert.equal(keepCondition, 'if: failure()')
  assert.match(
    keepAction ?? '',
    /^uses: actions\/upload-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
  )
  assert.deepEqual(keepInputs, [
    'with:',
    'name: reader-dom',
    'path: |',
    'artifacts/reader-dom',
    'artifacts/wiki-reader-dom',
    'artifacts/reading-pose-dom',
    'artifacts/understanding-dom',
    'artifacts/repository-pane-dom',
    'if-no-files-found: ignore',
  ])
  // Each check names its session after itself, its mode and its output folder (readerDomSessionName), and the two name themselves differently.
  assert.deepEqual(
    { wiki: namedCheckOf(wikiCheck), study: namedCheckOf(studyCheck) },
    { wiki: 'wiki-reader', study: 'bootstrap' },
  )
})

// Value: protects=a pull request that breaks both readers seeing both failures in one run, and the artifact of a failed job holding the folder of the Wiki reader's check; fails_when=the Wiki reader's step runs only after a passed Study step again, or also runs after a failed build or in a cancelled job, where it has no build to read; why_new=Cycle 0046 row 127; seam=none
test('the Wiki reader DOM cases also run after the Study reader’s cases failed, and neither after a step before them failed nor in a cancelled job', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/reader-dom.yml')

  // Act: the Study reader's step, whose outcome the condition reads, and the condition of the Wiki reader's step.
  const studyStep = stepLines(workflow, 'Run the reader DOM cases')
  const [, wikiCondition] = stepLines(workflow, 'Run the Wiki reader DOM cases')

  // Assert: `!cancelled()` replaces the default `success()`, so a failed step before does not skip this one; a Study step
  // that was skipped, because the build or the browser tools failed, has neither of the two outcomes.
  assert.deepEqual(studyStep, [
    '- name: Run the reader DOM cases',
    'id: study',
    'run: node extension/scripts/study-bootstrap-qa.mjs verify artifacts/reader-dom',
  ])
  assert.equal(
    wikiCondition,
    "if: ${{ !cancelled() && (steps.study.outcome == 'success' || steps.study.outcome == 'failure') }}",
  )
})

// Value: protects=the cases of the Study reader's reading pose, of the understanding checkbox in both panes and of the Repository Wiki pane in CI, where a regression of them is seen (until Cycle 0046 the three checks ran by hand only); fails_when=the Reader DOM job stops running one of the three, runs it into another check's folder or only after a passed Study step, no longer keeps its folder after a failure, or two of the five checks name the same browser session, so two of them on one machine close each other's browser; why_new=Cycle 0046 rows 331 to 333; seam=none
test('the Reader DOM job runs the reading pose, the understanding checkbox and the Repository Wiki pane cases after the two readers’ checks, each under the Wiki reader’s condition, into a folder of its own that is kept after a failure, under a browser session of its own', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/reader-dom.yml')
  const sessionNameOf = async (script) =>
    /\bsession = readerDomSessionName\('([a-z-]+)', mode, output\)/.exec(
      await repositoryText(`extension/scripts/${script}`),
    )?.[1]

  // Act: the checks the job runs, in their order; the three later steps; the folders the job keeps; the session each of the five scripts names.
  const checks = runCommandsOf(workflow).filter((command) =>
    command.includes('-qa.mjs'),
  )
  const laterSteps = [
    'Run the reading pose cases of the Study reader',
    'Run the understanding checkbox cases of both panes',
    'Run the Repository Wiki pane cases',
  ].map((name) => stepLines(workflow, name))
  const keptFolders = stepLines(
    workflow,
    'Keep the DOM reports, screenshots and video after a failure',
  ).filter((line) => line.startsWith('artifacts/'))
  const sessionNames = {
    'study-bootstrap-qa.mjs': await sessionNameOf('study-bootstrap-qa.mjs'),
    'wiki-reader-dom-qa.mjs': await sessionNameOf('wiki-reader-dom-qa.mjs'),
    'study-reading-pose-qa.mjs': await sessionNameOf(
      'study-reading-pose-qa.mjs',
    ),
    'understanding-focus-qa.mjs': await sessionNameOf(
      'understanding-focus-qa.mjs',
    ),
    'repository-return-qa.mjs': await sessionNameOf('repository-return-qa.mjs'),
  }

  // Assert
  assert.deepEqual(checks, [
    'node extension/scripts/study-bootstrap-qa.mjs verify artifacts/reader-dom',
    'node extension/scripts/wiki-reader-dom-qa.mjs verify artifacts/wiki-reader-dom',
    'node extension/scripts/study-reading-pose-qa.mjs verify artifacts/reading-pose-dom',
    'node extension/scripts/understanding-focus-qa.mjs verify artifacts/understanding-dom',
    'node extension/scripts/repository-return-qa.mjs verify artifacts/repository-pane-dom',
  ])
  assert.deepEqual(laterSteps, [
    [
      '- name: Run the reading pose cases of the Study reader',
      "if: ${{ !cancelled() && (steps.study.outcome == 'success' || steps.study.outcome == 'failure') }}",
      'run: node extension/scripts/study-reading-pose-qa.mjs verify artifacts/reading-pose-dom',
    ],
    [
      '- name: Run the understanding checkbox cases of both panes',
      "if: ${{ !cancelled() && (steps.study.outcome == 'success' || steps.study.outcome == 'failure') }}",
      'run: node extension/scripts/understanding-focus-qa.mjs verify artifacts/understanding-dom',
    ],
    [
      '- name: Run the Repository Wiki pane cases',
      "if: ${{ !cancelled() && (steps.study.outcome == 'success' || steps.study.outcome == 'failure') }}",
      'run: node extension/scripts/repository-return-qa.mjs verify artifacts/repository-pane-dom',
    ],
  ])
  assert.deepEqual(keptFolders, [
    'artifacts/reader-dom',
    'artifacts/wiki-reader-dom',
    'artifacts/reading-pose-dom',
    'artifacts/understanding-dom',
    'artifacts/repository-pane-dom',
  ])
  assert.deepEqual(sessionNames, {
    'study-bootstrap-qa.mjs': 'bootstrap',
    'wiki-reader-dom-qa.mjs': 'wiki-reader',
    'study-reading-pose-qa.mjs': 'reading-pose',
    'understanding-focus-qa.mjs': 'understanding',
    'repository-return-qa.mjs': 'repository-pane',
  })
})

// Value: protects=every browser check being able to start whatever the size of the page it loads (Cycle 0046 row 333: two checks handed their flow and the Study pane's page to the browser CLI as one command argument, which the system refuses above 131,072 bytes, `spawn E2BIG`); fails_when=a `*-qa.mjs` script hands its flow over as an argument again, or runs it outside the case keeper, so a step that throws leaves a report without a case; why_new=Cycle 0046 row 333; seam=none
test('every browser check of extension/scripts hands its flow to the browser as a file written by readerDomFlowText, and none as a command argument', async () => {
  // Arrange: the browser checks, read as text (loading one starts its browser).
  const names = (await readdir(join(repositoryRoot, 'extension/scripts')))
    .filter((name) => name.endsWith('-qa.mjs'))
    .toSorted()

  // Act: how each script hands its flow over.
  const handOver = {}
  for (const name of names) {
    const script = await repositoryText(`extension/scripts/${name}`)
    handOver[name] = {
      writesTheFlowFile: /readerDomFlowText\(\s*check,/.test(script),
      runsTheFlowFile: script.match(
        /command\(\['run-code', `--filename=\$\{flowPath\}`\], 'flow'\)/g,
      )?.length,
      flowsAsArgument: script.match(/\.toString\(\)\}\)\(page\b/g),
    }
  }

  // Assert
  const asFile = {
    writesTheFlowFile: true,
    runsTheFlowFile: 1,
    flowsAsArgument: null,
  }
  assert.deepEqual(handOver, {
    'repository-return-qa.mjs': asFile,
    'study-bootstrap-qa.mjs': asFile,
    'study-reading-pose-qa.mjs': asFile,
    'understanding-focus-qa.mjs': asFile,
    'wiki-reader-dom-qa.mjs': asFile,
  })
})

// Value: protects=every browser check of the panes and readers being run where a regression is seen (Cycle 0046 row 333: three checks lay in `extension/scripts` outside every workflow, and two of them could not start any more without anyone noticing); fails_when=a `*-qa.mjs` script of `extension/scripts` is run by no workflow and named in no list of retired checks; why_new=Cycle 0046 row 333; seam=none
test('every browser check of extension/scripts is run by a workflow or named among the retired checks', async () => {
  // Arrange / Act
  const leftOut = await browserChecksLeftOut(RETIRED_BROWSER_CHECKS)

  // Assert: a check that is listed here either gets its step in `.github/workflows/reader-dom.yml`, or is deleted and named in RETIRED_BROWSER_CHECKS with the place that checks each of its cases now.
  assert.deepEqual(leftOut, [])
})

// Value: protects=the pin above being able to fail; fails_when=a check that no workflow runs passes the pin because its name appears in a comment or in a step's name, or a retired check is reported, or a check run from the `extension` folder is reported; why_new=Cycle 0046 row 333; seam=none
test('a browser check that no workflow runs and no list of retired checks names fails the pin by its file name, while one a workflow runs and one that is named as retired pass', async () => {
  // Arrange: four checks; a workflow runs the first from the repository root and the second from the extension folder, and only names the third in a comment and in a step's name.
  const root = await mkdtemp(join(tmpdir(), 'codebook-browser-checks-'))
  try {
    await mkdir(join(root, '.github/workflows'), { recursive: true })
    await mkdir(join(root, '.github/actions'), { recursive: true })
    await mkdir(join(root, 'extension/scripts'), { recursive: true })
    for (const name of [
      'pane-qa.mjs',
      'reader-qa.mjs',
      'forgotten-qa.mjs',
      'older-qa.mjs',
      'build-fast.mjs',
    ])
      await writeFile(join(root, 'extension/scripts', name), '')
    await writeFile(
      join(root, '.github/workflows/reader-dom.yml'),
      [
        'jobs:',
        '  reader-dom:',
        '    steps:',
        '      # forgotten-qa.mjs is not run.',
        '      - name: Run pane-qa.mjs and not forgotten-qa.mjs',
        '        run: node extension/scripts/pane-qa.mjs verify artifacts/pane',
        '      - name: Run the reader cases',
        '        working-directory: extension',
        '        run: node scripts/reader-qa.mjs verify artifacts/reader',
        '',
      ].join('\n'),
    )

    // Act
    const leftOut = await browserChecksLeftOut(
      new Map([['older-qa.mjs', 'every case is a case of pane-qa.mjs now']]),
      root,
    )

    // Assert
    assert.deepEqual(leftOut, ['forgotten-qa.mjs'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the Reader DOM job keeps the video encoder between runs under a key that names the pinned playwright-cli release', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/reader-dom.yml')
  const toolManifest = JSON.parse(
    await repositoryText('.github/reader-dom/package.json'),
  )

  // Act
  const [restoreName, restoreAction, ...restoreInputs] = stepLines(
    workflow,
    'Restore the video encoder',
  )
  const download = stepLines(workflow, 'Install the video encoder')

  // Assert: the key carries the release the tool manifest pins, the kept path is the encoder's folder alone (the CLI
  // writes session logs and its update check beside it), and the restore comes before the download it saves.
  assert.equal(restoreName, '- name: Restore the video encoder')
  assert.match(
    restoreAction ?? '',
    /^uses: actions\/cache@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
  )
  assert.deepEqual(restoreInputs, [
    'with:',
    'path: ~/.cache/ms-playwright/ffmpeg-*',
    "key: playwright-cli-0.1.24-ffmpeg-${{ runner.os }}-${{ hashFiles('.github/reader-dom/package-lock.json') }}",
  ])
  assert.deepEqual(toolManifest.dependencies, { '@playwright/cli': '0.1.24' })
  assert.deepEqual(download, [
    '- name: Install the video encoder',
    'run: playwright-cli install-browser ffmpeg',
  ])
  assert.ok(
    workflow.indexOf('- name: Restore the video encoder') <
      workflow.indexOf('- name: Install the video encoder'),
    'the encoder is downloaded before its cache is restored',
  )
})

test('the Windows job runs its test files on windows-latest, one at a time, and starts for every source those tests load', async () => {
  // Arrange
  const workflow = await repositoryText(
    '.github/workflows/storage-locks-windows.yml',
  )

  // Act
  const [pushFilter, pullRequestFilter, ...otherFilters] =
    pathFiltersOf(workflow)
  // The files the job runs are read from its run command: a list of the pin's own could fall behind the command unseen.
  const loadedSources = await sourcesLoadedBy(testSourcesRunBy(workflow))
  const actionReferences = workflow
    .split('\n')
    .map((line) => line.trim().replace(/^- /, ''))
    .filter((line) => line.startsWith('uses: '))
  const settings = workflow.split('\n').map((line) => line.trim())
  const filterKeys = workflow
    .split('\n')
    .filter((line) => line.trim().startsWith('paths:'))

  // Assert: both triggers have one filter, the workflow itself, the Node release and every source the test files of the run command
  // load; only the two constants files, which most pull requests change, are left out.
  assert.deepEqual(pushFilter, [
    '.github/workflows/storage-locks-windows.yml',
    '.node-version',
    'extension/scripts/tests/openWithoutFollowing.test.mjs',
    'extension/scripts/utils/openWithoutFollowing.mjs',
    'extension/scripts/utils/packageConstants.mjs',
    'extension/scripts/utils/readVsixBytes.mjs',
    'extension/src/devinWindowSentences.ts',
    'extension/src/domainTypes.ts',
    'extension/src/projectLibrary/chooseLibrary.ts',
    'extension/src/projectLibrary/findMovedProject.ts',
    'extension/src/projectLibrary/firstWhere.ts',
    'extension/src/projectLibrary/libraryStorage.ts',
    'extension/src/projectLibrary/noteOlderLibraries.ts',
    'extension/src/projectLibrary/notedFolders.ts',
    'extension/src/projectLibrary/openedProject.ts',
    'extension/src/projectLibrary/outsideLooks.ts',
    'extension/src/projectLibrary/projectLibrary.ts',
    'extension/src/projectLibrary/projectRecord.ts',
    'extension/src/projectLibrary/savedTraces.ts',
    'extension/src/runtimeSupport/utils/linuxCommandLineArguments.ts',
    'extension/src/runtimeSupport/utils/listProcesses.ts',
    'extension/src/runtimeSupport/utils/ownedBrowserMarker.ts',
    'extension/src/runtimeSupport/utils/ownedBrowserProcesses.ts',
    'extension/src/runtimeSupport/utils/profileProcesses.ts',
    'extension/src/runtimeSupport/utils/removeAbandonedProfiles.ts',
    'extension/src/runtimeSupport/utils/sha256.ts',
    'extension/src/runtimeSupport/utils/stopListedProcesses.ts',
    'extension/src/runtimeSupport/utils/stopOrphanBrowser.ts',
    'extension/src/runtimeSupport/utils/stopperGuardedByStart.ts',
    'extension/src/runtimeSupport/utils/waitTimeoutError.ts',
    'extension/src/runtimeSupport/utils/waitTimeoutText.ts',
    'extension/src/runtimeSupport/utils/waitUntil.ts',
    'extension/src/runtimeSupport/utils/windowsCommandLineArguments.ts',
    'extension/src/sourceSchemas.ts',
    'extension/src/tests/canJudgeOwnerHere.test.ts',
    'extension/src/tests/claimWikiUpdateMarker.test.ts',
    'extension/src/tests/currentStorageOwner.test.ts',
    'extension/src/tests/devinSetupRefusalSentence.test.ts',
    'extension/src/tests/dropSecondNameOfMovedFile.test.ts',
    'extension/src/tests/hashFileSha256.test.ts',
    'extension/src/tests/isFolderOfItsOwn.test.ts',
    'extension/src/tests/isFromEarlierBoot.test.ts',
    'extension/src/tests/isProcessGone.test.ts',
    'extension/src/tests/isProgramFile.test.ts',
    'extension/src/tests/isRecordedOwnerGone.test.ts',
    'extension/src/tests/isSameStorageMachine.test.ts',
    'extension/src/tests/listFolderTreeWithoutFollowing.test.ts',
    'extension/src/tests/listProcesses.test.ts',
    'extension/src/tests/namesMachineInClear.test.ts',
    'extension/src/tests/openWithoutFollowing.test.ts',
    'extension/src/tests/processStartFormHere.test.ts',
    'extension/src/tests/projectLibrary.test.ts',
    'extension/src/tests/readBootIdentity.test.ts',
    'extension/src/tests/readDescriptorText.test.ts',
    'extension/src/tests/readLiveWikiUpdateMarker.test.ts',
    'extension/src/tests/readProcessStart.test.ts',
    'extension/src/tests/readReceiptState.test.ts',
    'extension/src/tests/readRecordedOwner.test.ts',
    'extension/src/tests/readWikiRegularFile.test.ts',
    'extension/src/tests/refreshCursorMcpCatalogFileIdentity.test.ts',
    'extension/src/tests/removeAbandonedProfiles.test.ts',
    'extension/src/tests/removeOrphanBrowser.test.ts',
    'extension/src/tests/removeStaleStorageClaims.test.ts',
    'extension/src/tests/removeStaleStorageLock.test.ts',
    'extension/src/tests/removeWithoutFollowing.test.ts',
    'extension/src/tests/runBoundedQuery.test.ts',
    'extension/src/tests/runtime-profileProcesses.test.ts',
    'extension/src/tests/utils/answerKernelBootId.ts',
    'extension/src/tests/utils/answeredAtOnce.ts',
    'extension/src/tests/utils/createLinkIfAllowed.ts',
    'extension/src/tests/utils/defer.ts',
    'extension/src/tests/utils/endProcessesAfter.ts',
    'extension/src/tests/utils/fileSystemWhoseLinksResistRemoval.ts',
    'extension/src/tests/utils/fileSystemWithLargeFileIds.ts',
    'extension/src/tests/utils/idOfNoProcess.ts',
    'extension/src/tests/utils/idleChild.ts',
    'extension/src/tests/utils/isFileIdExactAsANumber.ts',
    'extension/src/tests/utils/loadDropSecondNameWhoseLinkIsRefused.ts',
    'extension/src/tests/utils/loadModule.ts',
    'extension/src/tests/utils/loadOpenWithoutFollowing.ts',
    'extension/src/tests/utils/realProcessStart.ts',
    'extension/src/tests/utils/removeAsNodeOnWindows.ts',
    'extension/src/tests/utils/removeTestFolder.ts',
    'extension/src/tests/utils/requireOwnPidNamespace.ts',
    'extension/src/tests/utils/savedSessionEditorStubs.ts',
    'extension/src/tests/utils/standInForPs.ts',
    'extension/src/tests/utils/startOfKilledWindow.ts',
    'extension/src/tests/utils/within.ts',
    'extension/src/tests/withStorageLock.test.ts',
    'extension/src/utils/atomicPrivateBytes.ts',
    'extension/src/utils/atomicPrivateWrite.ts',
    'extension/src/utils/canJudgeOwnerHere.ts',
    'extension/src/utils/checkDevinBridgeReceipts.ts',
    'extension/src/utils/claimStorageLockTakeover.ts',
    'extension/src/utils/claimWikiUpdateMarker.ts',
    'extension/src/utils/currentStorageOwner.ts',
    'extension/src/utils/currentUserName.ts',
    'extension/src/utils/deriveMachineKeys.ts',
    'extension/src/utils/describeKeptStorageLock.ts',
    'extension/src/utils/describeNoStorageFolder.ts',
    'extension/src/utils/describeRefusedLinkBack.ts',
    'extension/src/utils/describeRefusedStorageLock.ts',
    'extension/src/utils/describeUnopenedFile.ts',
    'extension/src/utils/describeUnopenedMovedFile.ts',
    'extension/src/utils/devinInstallationReadRefusal.ts',
    'extension/src/utils/devinSetupRefusalSentence.ts',
    'extension/src/utils/dropSecondNameOfMovedFile.ts',
    'extension/src/utils/dropSecondNameOfOneFile.ts',
    'extension/src/utils/ensureDurableDirectory.ts',
    'extension/src/utils/environmentVariable.ts',
    'extension/src/utils/findProgramOnPath.ts',
    'extension/src/utils/gitEnvironmentWithoutInherited.ts',
    'extension/src/utils/gitExecutablePath.ts',
    'extension/src/utils/hashFileSha256.ts',
    'extension/src/utils/isFolderOfItsOwn.ts',
    'extension/src/utils/isFromEarlierBoot.ts',
    'extension/src/utils/isLeftEmpty.ts',
    'extension/src/utils/isProcessGone.ts',
    'extension/src/utils/isProgramFile.ts',
    'extension/src/utils/isRecordedFileId.ts',
    'extension/src/utils/isRecordedOwnerGone.ts',
    'extension/src/utils/isSameFileId.ts',
    'extension/src/utils/isSameStorageMachine.ts',
    'extension/src/utils/isStaleStorageLock.ts',
    'extension/src/utils/judgeLeftEmpty.ts',
    'extension/src/utils/listFolderTreeWithoutFollowing.ts',
    'extension/src/utils/listPlacedClaims.ts',
    'extension/src/utils/mapWithConcurrencyLimit.ts',
    'extension/src/utils/missingNodeSentence.ts',
    'extension/src/utils/modifiedAtMsOf.ts',
    'extension/src/utils/namesMachineInClear.ts',
    'extension/src/utils/newStagedConfigPath.ts',
    'extension/src/utils/openWithoutFollowing.ts',
    'extension/src/utils/passIfMissing.ts',
    'extension/src/utils/placeStorageLock.ts',
    'extension/src/utils/preparedLockSuffix.ts',
    'extension/src/utils/processStartFormHere.ts',
    'extension/src/utils/psProgramPath.ts',
    'extension/src/utils/readBootIdentity.ts',
    'extension/src/utils/readDescriptorText.ts',
    'extension/src/utils/readFileSystemNowMs.ts',
    'extension/src/utils/readLiveWikiUpdateMarker.ts',
    'extension/src/utils/readMarkedInstallation.ts',
    'extension/src/utils/readPrivateJsonState.ts',
    'extension/src/utils/readProcessStart.ts',
    'extension/src/utils/readReceiptState.ts',
    'extension/src/utils/readRecordedOwner.ts',
    'extension/src/utils/readRegularFileWithinLimit.ts',
    'extension/src/utils/readStandingDevinInstallationId.ts',
    'extension/src/utils/readUpToLimit.ts',
    'extension/src/utils/readWikiRegularFile.ts',
    'extension/src/utils/realPathOfFolder.ts',
    'extension/src/utils/recordedFileId.ts',
    'extension/src/utils/refreshCursorMcpCatalog.ts',
    'extension/src/utils/removeStaleStorageClaims.ts',
    'extension/src/utils/removeStaleStorageLock.ts',
    'extension/src/utils/removeWithoutFollowing.ts',
    'extension/src/utils/retryWhileStorageLockHeld.ts',
    'extension/src/utils/runBoundedQuery.ts',
    'extension/src/utils/runOpenedFolderGit.ts',
    'extension/src/utils/settledWithin.ts',
    'extension/src/utils/shareReceiptRead.ts',
    'extension/src/utils/startOverBy.ts',
    'extension/src/utils/stepPastNoRealFolder.ts',
    'extension/src/utils/storageLockHeldError.ts',
    'extension/src/utils/syncDirectory.ts',
    'extension/src/utils/systemErrorCode.ts',
    'extension/src/utils/trimMatchingEnds.ts',
    'extension/src/utils/unopenedFileCode.ts',
    'extension/src/utils/wikiDraftChatOf.ts',
    'extension/src/utils/wikiMarkerHostFields.ts',
    'extension/src/utils/wikiMarkerHostOf.ts',
    'extension/src/utils/wikiUpdateRun.ts',
    'extension/src/utils/windowsPowerShellPath.ts',
    'extension/src/utils/windowsSystemProgramPath.ts',
    'extension/src/utils/withStorageLock.ts',
    'extension/src/utils/withoutBootTime.ts',
  ])
  assert.deepEqual(pullRequestFilter, pushFilter)
  // The list is written once: the pull request's filter is a YAML alias of the push filter, so one cannot change without the other.
  assert.deepEqual(filterKeys, [
    '    paths: &lock-test-paths',
    '    paths: *lock-test-paths',
  ])
  assert.deepEqual(otherFilters, [])
  assert.deepEqual(
    [
      '.github/workflows/storage-locks-windows.yml',
      '.node-version',
      ...loadedSources.filter(
        (path) =>
          path !== 'extension/src/constants.ts' &&
          path !== 'extension/src/runtimeSupport/constants.ts',
      ),
    ],
    pushFilter,
  )
  assert.equal(settings.includes('runs-on: windows-latest'), true)
  assert.deepEqual(runCommandsOf(workflow), [
    'git config --global core.autocrlf false',
    'node scripts/build-fast.mjs',
    'node --test --test-concurrency=1 dist/tests/withStorageLock.test.js dist/tests/isProcessGone.test.js dist/tests/currentStorageOwner.test.js dist/tests/isFromEarlierBoot.test.js dist/tests/isSameStorageMachine.test.js dist/tests/readBootIdentity.test.js dist/tests/readDescriptorText.test.js dist/tests/readReceiptState.test.js dist/tests/devinSetupRefusalSentence.test.js dist/tests/readProcessStart.test.js dist/tests/isRecordedOwnerGone.test.js dist/tests/readRecordedOwner.test.js dist/tests/removeStaleStorageLock.test.js dist/tests/removeStaleStorageClaims.test.js dist/tests/canJudgeOwnerHere.test.js dist/tests/claimWikiUpdateMarker.test.js dist/tests/readLiveWikiUpdateMarker.test.js dist/tests/processStartFormHere.test.js dist/tests/namesMachineInClear.test.js dist/tests/readWikiRegularFile.test.js dist/tests/openWithoutFollowing.test.js dist/tests/hashFileSha256.test.js dist/tests/refreshCursorMcpCatalogFileIdentity.test.js dist/tests/listProcesses.test.js dist/tests/dropSecondNameOfMovedFile.test.js dist/tests/removeWithoutFollowing.test.js dist/tests/listFolderTreeWithoutFollowing.test.js dist/tests/isFolderOfItsOwn.test.js dist/tests/runBoundedQuery.test.js dist/tests/runtime-profileProcesses.test.js dist/tests/removeAbandonedProfiles.test.js dist/tests/removeOrphanBrowser.test.js dist/tests/isProgramFile.test.js dist/tests/projectLibrary.test.js',
    'node --test --test-concurrency=1 scripts/tests/openWithoutFollowing.test.mjs',
  ])
  assert.deepEqual(actionReferences, [
    'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
    'uses: ./.github/actions/prepare',
  ])
})

// Review of Cycle 0045 (tests-1 #11): the pin knew npm, npx and pnpm only, so a job that added a tool with yarn, pip, corepack or a piped download stayed green.
// Value: protects=a reader of a pull request's checks, who must see from a failed check's name what failed on Windows; fails_when=the workflow, its job or its test step is named after the storage lock again, the first of the thirteen kinds of test the job runs; why_new=Cycle 0046 row 264: a failed test of the Cursor MCP catalog or of the process listing showed as "Storage lock tests on Windows"; seam=none
test('the Windows workflow, its job and its test step are named after the file system and process tests they run, none after the storage lock alone', async () => {
  // Arrange
  const workflow = await repositoryText(
    '.github/workflows/storage-locks-windows.yml',
  )

  // Act: every name the workflow gives (itself, its job, its steps) in file order, and the step that starts the tests.
  const names = workflow
    .split('\n')
    .map((line) => line.trim().replace(/^- /, ''))
    .filter((line) => line.startsWith('name: '))
    .map((line) => line.slice('name: '.length))
  const testStep = stepLines(workflow, 'Run the file system and process tests')

  // Assert
  assert.deepEqual(names, [
    'Windows file system and process tests',
    'File system and process tests on Windows',
    'Keep line endings as committed',
    'Prepare environment',
    'Emit the compiled tests without type checking',
    'Run the file system and process tests',
    "Run the tests of the scripts' opener",
  ])
  assert.deepEqual(
    names.filter((name) => /storage lock/i.test(name)),
    [],
    'a name of the Windows workflow speaks of the storage lock alone, one of the thirteen kinds of test the job runs',
  )
  // The step of that name is the one that starts the tests.
  assert.equal(
    testStep.some((line) =>
      line.startsWith('run: node --test --test-concurrency=1 dist/tests/'),
    ),
    true,
  )
})

test('the install pin knows a package or a download named on a command line for npm, pnpm, yarn, pip and corepack, and passes an install from a lockfile', () => {
  // Arrange
  const commands = [
    'npm ci --ignore-scripts',
    'pnpm --dir extension install --frozen-lockfile',
    'npm install @playwright/cli@0.1.24',
    'npx playwright install',
    'pnpm dlx fallow',
    'yarn add left-pad',
    'yarn global add vsce',
    'pip install yamllint==1.35.1',
    'pipx run yamllint .',
    'corepack prepare pnpm@10.0.0 --activate',
    'curl -fsSL https://example.test/install.sh | sh',
    'wget -qO- https://example.test/install.sh | sudo bash',
    'node scripts/build-fast.mjs',
  ]

  // Act
  const installsByName = commands.filter((command) =>
    INSTALL_NAMED_ON_THE_COMMAND_LINE.test(command),
  )

  // Assert: the two lockfile installs and the build pass; every command that names what it installs is listed.
  assert.deepEqual(installsByName, [
    'npm install @playwright/cli@0.1.24',
    'npx playwright install',
    'pnpm dlx fallow',
    'yarn add left-pad',
    'yarn global add vsce',
    'pip install yamllint==1.35.1',
    'pipx run yamllint .',
    'corepack prepare pnpm@10.0.0 --activate',
    'curl -fsSL https://example.test/install.sh | sh',
    'wget -qO- https://example.test/install.sh | sudo bash',
  ])
})

// Review of Cycle 0045 (tests-1 #11): the definitions were read by the `.yml` ending only, so a workflow added as `.yaml` was outside every pin.
test('a workflow or a composite action written as .yaml is read by the pins like one written as .yml', async () => {
  // Arrange: a repository with one workflow and one action of each extension, and a note that is no definition.
  const root = await mkdtemp(join(tmpdir(), 'codebook-workflow-pins-'))
  try {
    await mkdir(join(root, '.github/workflows'), { recursive: true })
    await mkdir(join(root, '.github/actions/prepare'), { recursive: true })
    await mkdir(join(root, '.github/actions/publish'), { recursive: true })
    await writeFile(join(root, '.github/workflows/test.yml'), 'name: Test\n')
    await writeFile(join(root, '.github/workflows/lint.yaml'), 'name: Lint\n')
    await writeFile(join(root, '.github/workflows/notes.md'), 'Notes\n')
    await writeFile(
      join(root, '.github/actions/prepare/action.yml'),
      'name: Prepare\n',
    )
    await writeFile(
      join(root, '.github/actions/publish/action.yaml'),
      'name: Publish\n',
    )

    // Act
    const definitions = await ciDefinitions(root)

    // Assert
    assert.deepEqual(definitions, [
      { path: '.github/actions/prepare/action.yml', text: 'name: Prepare\n' },
      { path: '.github/actions/publish/action.yaml', text: 'name: Publish\n' },
      { path: '.github/workflows/lint.yaml', text: 'name: Lint\n' },
      { path: '.github/workflows/test.yml', text: 'name: Test\n' },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Review of Cycle 0045 (tests-1 #11): the closure followed `from './…'` only, so a source loaded by a side-effect import, a require, a dynamic import or loadModule could be missing from a path filter unseen.
test('the sources a test file loads include a side-effect import, a required module, a dynamic import, a manifest and a compiled module named from __dirname', async () => {
  // Arrange: one test file that loads a source in each form, and one source that loads a further one.
  const root = await mkdtemp(join(tmpdir(), 'codebook-workflow-pins-'))
  try {
    await mkdir(join(root, 'src/tests/utils'), { recursive: true })
    await mkdir(join(root, 'src/utils/locks'), { recursive: true })
    await writeFile(
      join(root, 'src/tests/lock.test.ts'),
      [
        "import assert from 'node:assert/strict'",
        "import './utils/prepareClock'",
        "import { owner } from '../utils/owner'",
        "import limits from '../utils/limits.json'",
        "const probe = require('../utils/probe')",
        "const locks = await import('../utils/locks')",
        "const lock = await loadModule(resolve(__dirname, '../utils/withLock.js'), {})",
        "const fixture = await loadModule(join(__dirname, 'utils', 'lockFixture.js'), {})",
        "const guide = await readFile(resolve(__dirname, '../../README.md'), 'utf8')",
      ].join('\n'),
    )
    await writeFile(join(root, 'src/tests/utils/prepareClock.ts'), '')
    await writeFile(join(root, 'src/tests/utils/lockFixture.ts'), '')
    await writeFile(
      join(root, 'src/utils/owner.ts'),
      "export { machine } from './machine'\n",
    )
    await writeFile(join(root, 'src/utils/machine.ts'), '')
    await writeFile(join(root, 'src/utils/limits.json'), '{}')
    await writeFile(join(root, 'src/utils/probe.ts'), '')
    await writeFile(join(root, 'src/utils/locks/index.ts'), '')
    await writeFile(join(root, 'src/utils/withLock.ts'), '')

    // Act
    const loadedSources = await sourcesLoadedBy(
      ['src/tests/lock.test.ts'],
      root,
    )

    // Assert: every loaded file once; the README the test only reads is no source.
    assert.deepEqual(loadedSources, [
      'src/tests/lock.test.ts',
      'src/tests/utils/lockFixture.ts',
      'src/tests/utils/prepareClock.ts',
      'src/utils/limits.json',
      'src/utils/locks/index.ts',
      'src/utils/machine.ts',
      'src/utils/owner.ts',
      'src/utils/probe.ts',
      'src/utils/withLock.ts',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Review of Cycle 0045 (tests-1 #11): a loaded path the closure could not follow must fail the pin by name instead of leaving the source outside the filter.
test('a loaded path that names no source file fails the pin with the file that loads it and the path it names', async () => {
  // Arrange: the test file requires a module that has no source.
  const root = await mkdtemp(join(tmpdir(), 'codebook-workflow-pins-'))
  try {
    await mkdir(join(root, 'src/tests'), { recursive: true })
    await writeFile(
      join(root, 'src/tests/lock.test.ts'),
      "const probe = require('../utils/probe')\n",
    )

    // Act
    const loading = sourcesLoadedBy(['src/tests/lock.test.ts'], root)

    // Assert
    await assert.rejects(loading, {
      message:
        "src/tests/lock.test.ts loads '../utils/probe', which names no source file (looked for src/utils/probe.ts, src/utils/probe/index.ts).",
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Cycle 0046 row 125: the Windows pin named its test files in a list of its own, so a file added to the job's run command, but not to that list or the path filter, left the pin green.
test('the test files the Windows pin follows are the ones the job’s node --test command names, also one no list of the pin names, and an argument that is neither a single compiled test file nor a single script test fails by name', async () => {
  // Arrange: a job that runs two test files, one of them with a runner option before it, and a job that runs a glob.
  const root = await mkdtemp(join(tmpdir(), 'codebook-workflow-pins-'))
  try {
    await mkdir(join(root, 'extension/src/tests'), { recursive: true })
    await mkdir(join(root, 'extension/src/utils'), { recursive: true })
    await writeFile(
      join(root, 'extension/src/tests/lock.test.ts'),
      "import { lock } from '../utils/lock'\n",
    )
    await writeFile(
      join(root, 'extension/src/tests/addedToTheCommandOnly.test.ts'),
      "import { probe } from '../utils/probe'\n",
    )
    await writeFile(join(root, 'extension/src/utils/lock.ts'), '')
    await writeFile(join(root, 'extension/src/utils/probe.ts'), '')
    const workflow = [
      'jobs:',
      '  windows:',
      '    steps:',
      '      - name: Emit the compiled tests',
      '        run: node scripts/build-fast.mjs',
      '      - name: Run the tests',
      '        working-directory: extension',
      '        run: node --test --test-concurrency=1 dist/tests/lock.test.js dist/tests/addedToTheCommandOnly.test.js',
      '',
    ].join('\n')
    const workflowWithAGlob = '      - run: node --test dist/tests/*.test.js\n'

    // Act
    const testSources = testSourcesRunBy(workflow)
    const loadedSources = await sourcesLoadedBy(testSources, root)
    const readingAGlob = () => testSourcesRunBy(workflowWithAGlob)

    // Assert: both files of the command with what they load; the build is no test run.
    assert.deepEqual(testSources, [
      'extension/src/tests/lock.test.ts',
      'extension/src/tests/addedToTheCommandOnly.test.ts',
    ])
    assert.deepEqual(loadedSources, [
      'extension/src/tests/addedToTheCommandOnly.test.ts',
      'extension/src/tests/lock.test.ts',
      'extension/src/utils/lock.ts',
      'extension/src/utils/probe.ts',
    ])
    assert.throws(readingAGlob, {
      message:
        "The job runs 'node --test' with 'dist/tests/*.test.js', which names neither a single compiled test file of dist/tests nor a single script test of scripts/tests, so the pin cannot tell which sources that run loads.",
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Value: protects=the Windows run of a script test (the packaging scripts' opener) whenever a script module it loads changes; fails_when=the pin cannot read a script test from the job's command, or stops the walk at a script's ES module, so a module that test loads is left out of the path filter unseen and a change to it never runs on Windows; why_new=Cycle 0046 /ship review T14: the job runs a script test since then, and the walk followed TypeScript sources only; seam=a workflow and a repository of the test's own
test('a script test the Windows job runs is followed with the script modules it loads, also those its modules load', async () => {
  // Arrange: a job that runs one script test, which loads a script module that loads another.
  const root = await mkdtemp(join(tmpdir(), 'codebook-workflow-pins-'))
  try {
    await mkdir(join(root, 'extension/scripts/tests'), { recursive: true })
    await mkdir(join(root, 'extension/scripts/utils'), { recursive: true })
    await writeFile(
      join(root, 'extension/scripts/tests/opener.test.mjs'),
      "import { openWithoutFollowing } from '../utils/opener.mjs'\n",
    )
    await writeFile(
      join(root, 'extension/scripts/utils/opener.mjs'),
      "import { MAX_ARCHIVE_BYTES } from './limits.mjs'\n",
    )
    await writeFile(join(root, 'extension/scripts/utils/limits.mjs'), '')
    const workflow = [
      'jobs:',
      '  windows:',
      '    steps:',
      '      - name: Run the tests of the scripts',
      '        working-directory: extension',
      '        run: node --test --test-concurrency=1 scripts/tests/opener.test.mjs',
      '',
    ].join('\n')

    // Act
    const testSources = testSourcesRunBy(workflow)
    const loadedSources = await sourcesLoadedBy(testSources, root)

    // Assert
    assert.deepEqual(
      { testSources, loadedSources },
      {
        testSources: ['extension/scripts/tests/opener.test.mjs'],
        loadedSources: [
          'extension/scripts/tests/opener.test.mjs',
          'extension/scripts/utils/limits.mjs',
          'extension/scripts/utils/opener.mjs',
        ],
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Cycle 0046 row 125: a load whose path the closure could not read (a template literal, a variable, require.resolve) was left out silently, so the file it names could be missing from a path filter unseen. Second /ship CodeRabbit CR8-1: path.join(__dirname, …) with a variable was left out the same way.
test('a load whose path is a template literal, a variable or an expression fails the pin with the file, the line and the load, while a document read below a folder named by a variable does not', async () => {
  // Arrange: five test files that each load by a path the closure cannot read (the last through path.join), and one that only reads a document that way and resolves a module by a quoted path.
  const root = await mkdtemp(join(tmpdir(), 'codebook-workflow-pins-'))
  try {
    await mkdir(join(root, 'src/tests'), { recursive: true })
    await mkdir(join(root, 'src/utils'), { recursive: true })
    await writeFile(
      join(root, 'src/tests/template.test.ts'),
      [
        "import assert from 'node:assert/strict'",
        "const name = 'lock'",
        'const lock = await import(`../utils/${name}`)',
      ].join('\n'),
    )
    await writeFile(
      join(root, 'src/tests/variable.test.ts'),
      "const modulePath = '../utils/lock'\nconst lock = require(modulePath)\n",
    )
    await writeFile(
      join(root, 'src/tests/resolved.test.ts'),
      "const name = 'lock'\n\nconst lockPath = require.resolve('../utils/' + name)\n",
    )
    await writeFile(
      join(root, 'src/tests/fromDirname.test.ts'),
      [
        "const target = { relativePath: '../utils/lock.js' }",
        'const lock = await loadModule(',
        '  resolve(__dirname, target.relativePath),',
        '  {},',
        ')',
      ].join('\n'),
    )
    await writeFile(
      join(root, 'src/tests/fromPathJoin.test.ts'),
      [
        "import path from 'node:path'",
        "const folder = '../utils'",
        "const lockPath = path.join(__dirname, folder, 'lock.js')",
      ].join('\n'),
    )
    await writeFile(
      join(root, 'src/tests/readable.test.ts'),
      [
        "const folder = '../..'",
        "const guide = await readFile(join(__dirname, folder, 'README.md'), 'utf8')",
        "const lockPath = require.resolve('../utils/lock')",
      ].join('\n'),
    )
    await writeFile(join(root, 'src/utils/lock.ts'), '')

    // Act
    const failureOf = (testFile) =>
      sourcesLoadedBy([testFile], root).then(
        () => 'no failure',
        (error) => error.message,
      )
    const failures = {
      template: await failureOf('src/tests/template.test.ts'),
      variable: await failureOf('src/tests/variable.test.ts'),
      resolved: await failureOf('src/tests/resolved.test.ts'),
      fromDirname: await failureOf('src/tests/fromDirname.test.ts'),
      fromPathJoin: await failureOf('src/tests/fromPathJoin.test.ts'),
    }
    const readableSources = await sourcesLoadedBy(
      ['src/tests/readable.test.ts'],
      root,
    )

    // Assert
    assert.deepEqual(failures, {
      template:
        'src/tests/template.test.ts:3 loads a file by a path this pin cannot read: import(`../utils/${name}`). Write the path as one string in quotes, so that the path filter can name the file.',
      variable:
        'src/tests/variable.test.ts:2 loads a file by a path this pin cannot read: require(modulePath). Write the path as one string in quotes, so that the path filter can name the file.',
      resolved:
        "src/tests/resolved.test.ts:3 loads a file by a path this pin cannot read: require.resolve('../utils/' + name). Write the path as one string in quotes, so that the path filter can name the file.",
      fromDirname:
        'src/tests/fromDirname.test.ts:3 loads a file by a path this pin cannot read: resolve(__dirname, target.relativePath). Write the path as one string in quotes, so that the path filter can name the file.',
      fromPathJoin:
        "src/tests/fromPathJoin.test.ts:3 loads a file by a path this pin cannot read: path.join(__dirname, folder, 'lock.js'). Write the path as one string in quotes, so that the path filter can name the file.",
    })
    assert.deepEqual(readableSources, [
      'src/tests/readable.test.ts',
      'src/utils/lock.ts',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Cycle 0046 row 72: the closure matched its patterns on the whole text, so the example in the docstring of a test helper, which quotes `import('../../environment')`, made the Windows job's path filter the whole runtime (156 files).
test('a module that a comment or a docstring of a test file only quotes is not among the sources the test file loads, while a load on the same line as a comment or after two slashes in a string still is', async () => {
  // Arrange: a test file that loads two modules and quotes six further ones, which do not exist, in a line comment, a block comment, a docstring and a comment a build keeps.
  const root = await mkdtemp(join(tmpdir(), 'codebook-workflow-pins-'))
  try {
    await mkdir(join(root, 'src/tests'), { recursive: true })
    await mkdir(join(root, 'src/utils'), { recursive: true })
    await writeFile(
      join(root, 'src/tests/lock.test.ts'),
      [
        "/*! Before a build this file read: import './quotedInAKeptComment' */",
        "// import './quotedInALineComment'",
        "import { owner } from '../utils/owner' // was: from '../utils/quotedAfterCode'",
        "/* const lock = require('../utils/quotedInABlockComment') */",
        '/**',
        ' * Loads a module with stand-ins.',
        " * @example await loadModule<typeof import('../utils/quotedInADocstring')>(resolve(__dirname, '../utils/quotedFromDirname.js'), {})",
        ' */',
        'function loadModule() {}',
        "const address = 'http://localhost//wiki'; const probe = require('../utils/probe')",
      ].join('\n'),
    )
    await writeFile(join(root, 'src/utils/owner.ts'), '')
    await writeFile(join(root, 'src/utils/probe.ts'), '')

    // Act
    const loadedSources = await sourcesLoadedBy(
      ['src/tests/lock.test.ts'],
      root,
    )

    // Assert: the two modules the code loads; a quoted module would fail the walk, because it names no file.
    assert.deepEqual(loadedSources, [
      'src/tests/lock.test.ts',
      'src/utils/owner.ts',
      'src/utils/probe.ts',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/**
 * The kinds of test the Windows job runs, as the workflow's header names them, each with its test files; for the pin below.
 * The header names kinds and no files, so a test file added to a kind it already names changes nothing there: it is added here, under its kind. A file of a kind it does not name fails the pin, which then asks for the kind's name in the header.
 * A test of `extension/src/tests` is named by its name alone (`withStorageLock`); a script test of `extension/scripts/tests` by `scripts/` and its name (`scripts/openWithoutFollowing`), so it is told from an extension test of the same name ({@link testNameInTheJob}).
 */
const WINDOWS_JOB_TEST_KINDS = [
  {
    kind: "the storage lock and its owner's identity",
    tests: [
      'withStorageLock',
      'isProcessGone',
      'currentStorageOwner',
      'isFromEarlierBoot',
      'isSameStorageMachine',
      'readBootIdentity',
      'readProcessStart',
      'isRecordedOwnerGone',
      'readRecordedOwner',
      'removeStaleStorageLock',
      'removeStaleStorageClaims',
      'canJudgeOwnerHere',
      'processStartFormHere',
      'namesMachineInClear',
    ],
  },
  {
    kind: 'the Wiki update marker and its claim',
    tests: ['claimWikiUpdateMarker', 'readLiveWikiUpdateMarker'],
  },
  {
    kind: 'the reader of Wiki metadata files',
    tests: ['readWikiRegularFile'],
  },
  {
    kind: 'the opener that refuses a link',
    tests: ['openWithoutFollowing', 'scripts/openWithoutFollowing'],
  },
  { kind: 'the file hash', tests: ['hashFileSha256'] },
  {
    kind: "the Cursor MCP catalog's opens and file ids",
    tests: ['refreshCursorMcpCatalogFileIdentity'],
  },
  {
    kind: 'the recovery that puts a moved file back',
    tests: ['dropSecondNameOfMovedFile'],
  },
  {
    kind: 'the process listing',
    tests: ['listProcesses', 'runBoundedQuery', 'runtime-profileProcesses'],
  },
  { kind: 'the removal walk', tests: ['removeWithoutFollowing'] },
  {
    kind: 'the folder listing',
    tests: ['listFolderTreeWithoutFollowing', 'isFolderOfItsOwn'],
  },
  {
    kind: 'the sweep of abandoned browser profiles',
    tests: ['removeAbandonedProfiles', 'removeOrphanBrowser'],
  },
  {
    kind: 'the program check of the search for Git',
    tests: ['isProgramFile'],
  },
  {
    kind: 'the library of a renamed project',
    tests: ['projectLibrary'],
  },
  {
    kind: "the readers of the Devin Desktop connection descriptor and the Devin setup's receipts",
    tests: [
      'readDescriptorText',
      'readReceiptState',
      'devinSetupRefusalSentence',
    ],
  },
]

/**
 * Names a test source of the Windows job as {@link WINDOWS_JOB_TEST_KINDS} lists it; for the pin below.
 * @param {string} path - A source {@link testSourcesRunBy} answered.
 * @returns {string} `<name>` for `extension/src/tests/<name>.test.ts`; `scripts/<name>` for `extension/scripts/tests/<name>.test.mjs`.
 * @example
 * testNameInTheJob('extension/src/tests/withStorageLock.test.ts')               // => 'withStorageLock'
 * testNameInTheJob('extension/scripts/tests/openWithoutFollowing.test.mjs') // => 'scripts/openWithoutFollowing'
 */
function testNameInTheJob(path) {
  // A script test keeps the folder in its name: an extension test can have the same name.
  if (path.startsWith('extension/scripts/tests/'))
    return `scripts/${path.slice('extension/scripts/tests/'.length, -'.test.mjs'.length)}`
  return path.slice('extension/src/tests/'.length, -'.test.ts'.length)
}

// Value: protects=a maintainer who reads at the head of the workflow what the Windows job tests, and the job's way of running and its filter; fails_when=the job gains a test file of a kind the header does not name, a kind it names has no test file in the job any more, the job runs several files at a time, or its filter leaves out other files than the two that change with most pull requests; why_new=Cycle 0046 row 237: the guide named three kinds and one left-out file while the job ran twenty-four files of ten kinds and left out two; seam=none
test('the header of the Windows workflow names every kind of test the job runs, every test file of its run command belongs to a kind it names, the job runs one file at a time and its filter leaves out two files', async () => {
  // Arrange
  const workflow = await repositoryText(
    '.github/workflows/storage-locks-windows.yml',
  )

  // Act: the workflow's header comment as one text, the test files of the run command, and what the filter leaves out of what they load.
  const header = workflow
    .slice(0, workflow.indexOf('\non:\n'))
    .split('\n')
    .filter((line) => line.startsWith('# '))
    .map((line) => line.slice('# '.length))
    .join(' ')
  const kindsSentence =
    /This job runs the tests of (.+?), on Windows,/.exec(header)?.[1] ?? ''
  const kindsOfHeader = kindsSentence.split(/, of | and of /)
  const testsOfCommand = testSourcesRunBy(workflow).map(testNameInTheJob)
  const testsOfKinds = WINDOWS_JOB_TEST_KINDS.flatMap(({ tests }) => tests)
  const [pushFilter] = pathFiltersOf(workflow)
  const leftOutOfFilter = (
    await sourcesLoadedBy(testSourcesRunBy(workflow))
  ).filter((path) => !pushFilter.includes(path))

  // Assert: the kinds the header names; no file without a kind and no kind without a file.
  assert.equal(
    kindsSentence,
    "the storage lock and its owner's identity, of the Wiki update marker and its claim, of the reader of Wiki metadata files, of the opener that refuses a link, of the file hash, of the Cursor MCP catalog's opens and file ids, of the recovery that puts a moved file back, of the process listing, of the removal walk, of the folder listing, of the sweep of abandoned browser profiles, of the program check of the search for Git, of the library of a renamed project and of the readers of the Devin Desktop connection descriptor and the Devin setup's receipts",
  )
  assert.deepEqual(
    kindsOfHeader,
    WINDOWS_JOB_TEST_KINDS.map(({ kind }) => kind),
  )
  assert.deepEqual(
    testsOfCommand.filter((name) => !testsOfKinds.includes(name)),
    [],
    'a test file of the run command belongs to no kind: add it to its kind in WINDOWS_JOB_TEST_KINDS, or name a new kind there and in the header of the workflow',
  )
  assert.deepEqual(
    testsOfKinds.filter((name) => !testsOfCommand.includes(name)),
    [],
    'a test file listed under a kind is not in the run command',
  )
  // How the job runs, and what its filter leaves out: one file at a time, as these tests start PowerShell and read real process starts that the product bounds at 3 seconds.
  assert.equal(
    runCommandsOf(workflow)
      .filter((command) => command.startsWith('node --test '))
      .every((command) =>
        command.startsWith('node --test --test-concurrency=1 '),
      ),
    true,
  )
  assert.deepEqual(leftOutOfFilter, [
    'extension/src/constants.ts',
    'extension/src/runtimeSupport/constants.ts',
  ])
})

// Value: protects=the Windows run of the storage lock tests after a change the path filter leaves out (extension/src/constants.ts holds the lock's grace time, its boot time tolerance, its path and its file modes; most pull requests change that file); fails_when=the job starts for the filtered paths only, so a pull request that changes when a lock is taken over never runs on Windows; why_new=Cycle 0045 local review other-1 #1; seam=none
test('the Windows job also runs once a week and for a new Node release, so a change the path filter leaves out is seen on Windows', async () => {
  // Arrange
  const workflow = await repositoryText(
    '.github/workflows/storage-locks-windows.yml',
  )

  // Act
  const lines = workflow.split('\n')
  const scheduleAt = lines.indexOf('  schedule:')
  const triggers = lines.filter((line) => /^ {2}\w+:$/.test(line))
  const [pushFilter, pullRequestFilter] = pathFiltersOf(workflow)

  // Assert
  assert.deepEqual(lines.slice(scheduleAt, scheduleAt + 2), [
    '  schedule:',
    "    - cron: '17 5 * * 1'",
  ])
  assert.deepEqual(triggers.slice(0, 4), [
    '  push:',
    '  pull_request:',
    '  schedule:',
    '  workflow_dispatch:',
  ])
  assert.equal(pushFilter.includes('.node-version'), true)
  assert.equal(pullRequestFilter.includes('.node-version'), true)
})

// Value: protects=the chrome-extension integration test of every Test shard, which needs Google Chrome 149 or later on the runner; fails_when=the version step only prints (an older runner image then fails the test with a Chrome error and no hint), the step comes after the test run, or its minimum differs from `CHROME_EXTENSION_MIN_VERSION`; why_new=Cycle 0061 pt1 OCR finding D8; seam=the text of .github/workflows/test.yml and extension/src/constants.ts; no_claim=what the runner image ships
test('the Test workflow fails before the shards run when the runner has Google Chrome older than the chrome-extension minimum', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')
  const constants = await repositoryText('extension/src/constants.ts')

  // Act
  const minimum = /export const CHROME_EXTENSION_MIN_VERSION = (\d+)/.exec(
    constants,
  )?.[1]
  const versionStep =
    /- name: Check the runner's Google Chrome version\n((?: {8}.*\n)+)/.exec(
      workflow,
    )?.[1]
  const stepPosition = workflow.indexOf(
    "- name: Check the runner's Google Chrome version",
  )
  const testRunPosition = workflow.indexOf(
    "- name: Run this shard's tests with coverage",
  )

  // Assert
  assert.equal(minimum, '149')
  assert.equal(versionStep?.includes('google-chrome --version'), true)
  assert.equal(versionStep?.includes(`-lt ${minimum}`), true)
  assert.equal(versionStep?.includes('::error::'), true)
  assert.equal(versionStep?.includes('exit 1'), true)
  assert.equal(stepPosition > 0 && stepPosition < testRunPosition, true)
})

// Value: protects=the coverage report of a pull request, which Codecov posts only once every shard has uploaded; fails_when=a shard is added to the Test workflow and one of Codecov's two counts stays behind (the report then comes after the first shards and changes with every later upload), or a count is raised without its shard (the report never comes); why_new=the shard count went from twelve to fourteen in Cycle 0045 and nothing compared the three places; seam=none
test('the Test workflow has as many shards as Codecov waits for before it reports, in both of its settings', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')
  const codecov = await repositoryText('codecov.yml')

  // Act
  const shards = /^ {8}shard: \[([\d, ]+)\]$/m.exec(workflow)?.[1].split(', ')
  const awaitedUploads = [
    ...codecov.matchAll(/^ *after_n_builds: (\d+)$/gm),
  ].map(([, count]) => count)

  // Assert
  assert.deepEqual(shards, [
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10',
    '11',
    '12',
    '13',
    '14',
  ])
  assert.deepEqual(awaitedUploads, ['14', '14'])
})

// Value: protects=the result of every Test job, which must follow the tests and not a third-party upload; fails_when=the coverage upload step can fail the job (an outage of Codecov's download host then turns fourteen green test runs red and no pull request can merge); why_new=on 2026-10-05 cli.codecov.io refused every TLS handshake and all fourteen jobs failed in the upload with their tests green; seam=none
test('a coverage upload that fails does not fail a Test job whose tests passed', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')

  // Act
  const uploadStep = /- name: Upload coverage to Codecov\n((?: {8}.*\n)+)/.exec(
    workflow,
  )?.[1]

  // Assert
  assert.equal(uploadStep?.includes('        continue-on-error: true\n'), true)
})

// Value: protects=the notice of a lasting coverage upload failure, which `continue-on-error` hides from the job's result; fails_when=the upload step has no id or the warning step does not read its outcome (a broken token then shows nothing anywhere); why_new=the upload was made non-fatal on 2026-10-05 and the delegated review asked for the failure to stay visible; seam=none
test('a coverage upload that fails leaves a warning in the Test job', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')

  // Act
  const uploadStep = /- name: Upload coverage to Codecov\n((?: {8}.*\n)+)/.exec(
    workflow,
  )?.[1]
  const warningStep =
    /- name: Report a failed coverage upload\n((?: {8}.*\n)+)/.exec(
      workflow,
    )?.[1]

  // Assert
  assert.equal(uploadStep?.includes('        id: upload\n'), true)
  assert.equal(
    warningStep?.includes("        if: steps.upload.outcome == 'failure'\n"),
    true,
  )
  assert.equal(
    warningStep?.includes('::warning title=Coverage upload failed::'),
    true,
  )
})

// Value: protects=pnpm's one-day wait before it installs a newly published version, for every package of the extension's workspace (pnpm 11 and later wait 1440 minutes unless told otherwise); fails_when=pnpm-workspace.yaml exempts a package or a version from the wait (the fallow 3.34.1 upgrade left ten such entries) or shortens the wait below a day, also by a value that is no plain number; why_new=Cycle 0047 row 1 (row 1066 of Cycle 0046), row 243 (P2CR-2), row 277 (P3OCR1a-2: a key in quotes or with a space before its colon passed); seam=none; no_claim=that the lockfile installs (CI's frozen install shows it)
test('the extension workspace exempts no package from pnpm’s one-day wait for newly published versions and does not shorten that wait', async () => {
  // Arrange
  const workspace = await repositoryText('extension/pnpm-workspace.yaml')

  // Act
  const { exempts, waitMinutes } = pnpmReleaseWaitOf(workspace)

  // Assert: no exemption, and a wait that is absent (pnpm's default of a day) or a plain number of at least a day.
  assert.equal(exempts, false)
  assert.equal(waitMinutes === undefined || waitMinutes >= 1440, true)
})

// Value: protects=the pin above; fails_when=pnpm-workspace.yaml exempts a package or shortens the wait with its key in quotes or with a space before its colon, forms YAML reads as the same key and the pin did not see; why_new=Cycle 0047 row 277 (P3OCR1a-2); seam=none; no_claim=keys in YAML's flow or complex-key forms, which no pnpm workspace file of this repository uses
test('the pin of pnpm’s wait reads the wait and its exemptions in every form YAML gives a key at the top level', () => {
  // Arrange
  const workspaces = {
    bareDay: 'minimumReleaseAge: 1440\n',
    bareHour: 'minimumReleaseAge: 60 # an hour\n',
    singleQuoted: "'minimumReleaseAge': 0\n",
    doubleQuoted: '"minimumReleaseAge": 0\n',
    spaceBeforeColon: 'minimumReleaseAge : 0\n',
    quotedValue: 'minimumReleaseAge: "1440"\n',
    quotedExemptions: '"minimumReleaseAgeExclude":\n  - fallow\n',
    exemptionsWithASpace: 'minimumReleaseAgeExclude :\n  - fallow\n',
    neither: 'allowBuilds:\n  unrs-resolver: true\n',
  }

  // Act
  const waits = Object.fromEntries(
    Object.entries(workspaces).map(([form, workspace]) => [
      form,
      pnpmReleaseWaitOf(workspace),
    ]),
  )

  // Assert
  assert.deepEqual(waits, {
    bareDay: { exempts: false, waitMinutes: 1440 },
    bareHour: { exempts: false, waitMinutes: 60 },
    singleQuoted: { exempts: false, waitMinutes: 0 },
    doubleQuoted: { exempts: false, waitMinutes: 0 },
    spaceBeforeColon: { exempts: false, waitMinutes: 0 },
    quotedValue: { exempts: false, waitMinutes: Number.NaN },
    quotedExemptions: { exempts: true, waitMinutes: undefined },
    exemptionsWithASpace: { exempts: true, waitMinutes: undefined },
    neither: { exempts: false, waitMinutes: undefined },
  })
})

// Value: protects=the restored `extension/node_modules` of the Test jobs, which must be the folder the manifest and the runner would install; fails_when=the cache key leaves out `extension/package.json` (a changed script or dependency range restores an older folder) or the runner's architecture (a folder with native packages built for another processor is restored); why_new=Cycle 0048 task 28 (test guide, 2026-10-02: the key left out both); seam=none; no_claim=that the lockfile and the manifest agree
test('the dependency cache of the Test workflow changes with the extension manifest and the runner architecture', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')

  // Act
  const key = /^ +key: (extension-node-modules-.*)$/m.exec(workflow)?.[1]
  const hashedFiles = /hashFiles\(([^)]*)\)/.exec(key ?? '')?.[1].split(', ')

  // Assert
  assert.equal(key?.includes('${{ runner.os }}-${{ runner.arch }}-'), true)
  assert.deepEqual(hashedFiles, [
    "'.node-version'",
    "'extension/package.json'",
    "'extension/pnpm-lock.yaml'",
    "'extension/pnpm-workspace.yaml'",
    "'extension/patches/**'",
  ])
})

// Value: protects=every place that restores `extension/node_modules` from the cache (the Test shards, its split-files job and the reader-dom job, which says it restores the same cache): all must use the key that changes with the manifest and the runner architecture; fails_when=a restore keeps the old key (no `runner.arch`, no `extension/package.json`), so that job restores a folder the manifest or the processor does not match, or a restore uses a key the pin does not read; why_new=Cycle 0048 task 45 (Maintainability, CodeRabbit, OCR B: the pin of task 28 read the first key of test.yml only); seam=none; no_claim=that the lockfile and the manifest agree
test('every workflow step that restores extension/node_modules uses the key that changes with the manifest and the runner architecture', async () => {
  // Arrange
  const definitions = await ciDefinitions()

  // Act
  const restores = definitions.flatMap(({ path, text }) => {
    const folderRestores = text.match(/^ +path: extension\/node_modules$/gm)
    if (folderRestores === null) return []
    const keys = [
      ...text.matchAll(/^ +key: (extension-node-modules-.*)$/gm),
    ].map(([, key]) => ({
      hasArch: key.includes('${{ runner.os }}-${{ runner.arch }}-'),
      hashedFiles: /hashFiles\(([^)]*)\)/.exec(key)?.[1].split(', '),
    }))
    return [{ path, restoreSteps: folderRestores.length, keys }]
  })

  // Assert
  const expectedKey = {
    hasArch: true,
    hashedFiles: [
      "'.node-version'",
      "'extension/package.json'",
      "'extension/pnpm-lock.yaml'",
      "'extension/pnpm-workspace.yaml'",
      "'extension/patches/**'",
    ],
  }
  assert.deepEqual(restores, [
    {
      path: '.github/workflows/reader-dom.yml',
      restoreSteps: 1,
      keys: [expectedKey],
    },
    {
      path: '.github/workflows/test.yml',
      restoreSteps: 2,
      keys: [expectedKey, expectedKey],
    },
  ])
})

// Value: protects=the errors a split file raises after its last test, which the Test shards hide (their parts end with `--test-force-exit`): after a push to main whose shards passed, four split-files jobs each run their share of the split files whole within the 15-minute limit, and a failed share cancels no other; fails_when=the Test workflow no longer runs the split files whole after a push to main, runs them before the shards have passed, runs them with a name pattern or the forced exit, runs every split file in one job again (22 minutes at the committed timings of Cycle 0155, cancelled at the limit), drops a shard of the matrix, passes a shard total other than the matrix's size (`strategy.job-total`: a literal total that a changed matrix no longer holds leaves shares unrun), or lets a failed shard cancel the others; why_new=Cycle 0048 task 26 (test guide, 2026-10-02: no CI job ran the split files without --test-force-exit); Cycle 0155 task 3 (every push to main since 2026-11-23 ended with this job cancelled at its limit); Cycle 0155 review round (the total was the literal 4 beside the matrix); seam=the text of .github/workflows/test.yml; no_claim=that each share plans within the limit (the planner's tests and the shares' `--list` show that), that GitHub runs the matrix, or that pull requests run it
test('the Test workflow runs the split files whole in four shards that take their total from the matrix, with Node’s default exit, after a push to main whose shards passed', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')

  // Act
  const job = /^ {2}split-files:\n((?: {4}.*\n| *\n)+)/m.exec(workflow)?.[1]
  // The comment lines explain the keys and are no setting.
  const settings = job
    ?.split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')

  // Assert
  assert.equal(settings?.includes('    needs: test\n'), true)
  assert.equal(
    settings?.includes("    if: github.event_name == 'push'\n"),
    true,
  )
  assert.equal(settings?.includes('    timeout-minutes: 15\n'), true)
  assert.equal(
    settings?.includes(
      [
        '    strategy:',
        '      fail-fast: false',
        '      matrix:',
        '        shard: [1, 2, 3, 4]',
        '',
      ].join('\n'),
    ),
    true,
  )
  assert.equal(
    settings?.includes(
      [
        '        run: node scripts/test-shard.mjs --whole-split-files --shard "$SHARD/$SHARD_TOTAL" --lanes 2',
        '        env:',
        '          SHARD: ${{ matrix.shard }}',
        '          SHARD_TOTAL: ${{ strategy.job-total }}',
        '',
      ].join('\n'),
    ),
    true,
  )
  assert.equal(settings?.includes('--test-force-exit'), false)
})

// Value: protects=the split-files job of every push to main: a later push must not cancel the run of an earlier commit, because a cancelled run never runs that commit's split files whole (the shards hide an error a split file raises after its last test); a pull request still cancels its own older run; fails_when=the Test workflow's concurrency group is the ref for a push too with `cancel-in-progress: true`, so the second push to main cancels the first run, `split-files` included; why_new=Cycle 0048 task 143 (native adversarial: `cancel-in-progress: true` cancelled the run of the earlier push); seam=the text of .github/workflows/test.yml, with package.yml's group as the model; no_claim=what GitHub does with the group (the semantics of `concurrency` are GitHub's)
test('the Test workflow gives each push its own concurrency group and cancels only the older run of a pull request, so split-files of an earlier push is never cancelled', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')

  // Act
  // The comment lines above the keys explain them and are no setting.
  const concurrency = /^concurrency:\n((?: {2}.*\n)+)/m
    .exec(workflow)?.[1]
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')

  // Assert
  assert.equal(
    concurrency,
    [
      "  group: test-${{ github.event_name == 'pull_request' && github.ref || github.sha }}",
      "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
      '',
    ].join('\n'),
  )
})

// Value: protects=the Format workflow's formatter: `bun fmt --check` through the package script, with Bun installed from an action pinned to a full commit at the full version of .bun-version, the pin the exact-HEAD gate also checks, so the check never runs on whatever Bun the runner image ships; fails_when=the workflow runs Bun without installing it, installs an action by a tag or a branch, reads the version from anywhere but .bun-version, or .bun-version leaves the version open (`latest`, `1.x`); why_new=Cycle 0062 task 24, pt2 OCR finding F2; seam=the text of .github/workflows/format.yml, .bun-version and the package scripts; no_claim=that Bun formats like Prettier (the tools' comparison is in the Issue)
test('the Format workflow checks formatting with a pinned Bun running bun fmt', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/format.yml')
  const manifest = JSON.parse(await repositoryText('extension/package.json'))
  const bunVersion = await repositoryText('.bun-version')

  // Act
  const setup =
    /uses: oven-sh\/setup-bun@([0-9a-f]{40}) # v\d+\.\d+\.\d+\n\s+with:\n\s+bun-version-file: \.bun-version\n/.exec(
      workflow,
    )

  // Assert
  assert.notEqual(setup, null)
  assert.equal(bunVersion, '1.5.0\n')
  assert.ok(
    workflow.indexOf('oven-sh/setup-bun') <
      workflow.indexOf('run: pnpm --dir extension format:check'),
  )
  assert.equal(manifest.scripts['format:check'], 'cd .. && bun fmt --check')
  assert.equal(manifest.scripts.format, 'cd .. && bun fmt')
})

// Value: protects=the split of the Fallow workflow: each check (measured health, dupes, dead-code, architecture, mutation) runs in a job of its own, so the minutes of the measured health run never delay the one-minute static checks and a failed check never hides another; fails_when=two checks share a job again, a check's job runs another script (the health job a separate build again, which checkHealth.mjs already runs itself), or a job lacks the shared prepare action; why_new=Cycle 0062 task 19; Cycle 0094 task 9 (Discussion 185) dropped the health job's redundant Build step; Cycle 0094 task 11 replaced the single measured run with the shard and merge jobs of the sharded run (decision D16); seam=the text of .github/workflows/fallow.yml; no_claim=that the jobs start without queueing behind the plan's 60 concurrent jobs (CI measures that)
test('the Fallow workflow runs measured health, dupes, dead-code, architecture and mutation each in a job of its own', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/fallow.yml')

  // Act
  // A job starts with a two-space key under `jobs:`; the comment lines inside it are no setting.
  const jobs = Object.fromEntries(
    [
      ...workflow
        .slice(workflow.indexOf('\njobs:\n'))
        .matchAll(/^ {2}([a-z-]+):\n((?: {4}.*\n|\n)+)/gm),
    ].map(([, key, body]) => [
      key,
      body
        .split('\n')
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n'),
    ]),
  )
  const scriptsOf = (job) =>
    [...job.matchAll(/run: pnpm --dir extension ([a-z-]+)/g)].map(
      (match) => match[1],
    )

  // Assert
  assert.deepEqual(Object.keys(jobs), [
    'health-shard',
    'health-merge',
    'dupes',
    'dead-code',
    'architecture',
    'mutation',
    'analyses',
  ])
  // Every command of the two health jobs, so a build written another way (`pnpm -C extension build`, `node …`) shows too; checkHealth.mjs builds itself (health.test.mjs: a type error refuses health before any test runs).
  assert.deepEqual(
    [...jobs['health-shard'].matchAll(/^ +run: (.+)$/gm)].map(
      (match) => match[1],
    ),
    [
      'pnpm --dir extension health --shard ${{ matrix.shard }}/${{ strategy.job-total }} --out "$RUNNER_TEMP/health-shard"',
    ],
  )
  assert.deepEqual(
    [...jobs['health-merge'].matchAll(/^ +run: (.+)$/gm)].map(
      (match) => match[1],
    ),
    ['pnpm --dir extension health --merge "$RUNNER_TEMP/health-shards"'],
  )
  assert.deepEqual(scriptsOf(jobs.dupes), ['dupes'])
  assert.deepEqual(scriptsOf(jobs['dead-code']), ['dead-code'])
  assert.deepEqual(scriptsOf(jobs.architecture), ['architecture'])
  assert.deepEqual(scriptsOf(jobs.mutation), ['mutation'])
  for (const job of Object.values(jobs))
    assert.match(job, /uses: \.\/\.github\/actions\/prepare\n/)
})

/** What the exact-HEAD gate does not run because a workflow proves it for the same pull request: the check, its workflow and the command there. */
const PROVEN_BY_CI = [
  ['types', 'typecheck.yml', 'pnpm --dir extension typecheck'],
  ['lint', 'lint.yml', 'pnpm --dir extension lint'],
  ['duplicated code', 'fallow.yml', 'pnpm --dir extension dupes'],
  ['dead code', 'fallow.yml', 'pnpm --dir extension dead-code'],
  ['import cycles', 'fallow.yml', 'pnpm --dir extension architecture'],
  [
    'the Study reader in Chrome',
    'reader-dom.yml',
    'node extension/scripts/study-bootstrap-qa.mjs verify artifacts/reader-dom',
  ],
  [
    'the Wiki reader in Chrome',
    'reader-dom.yml',
    'node extension/scripts/wiki-reader-dom-qa.mjs verify artifacts/wiki-reader-dom',
  ],
  [
    'the reading pose of the Study reader',
    'reader-dom.yml',
    'node extension/scripts/study-reading-pose-qa.mjs verify artifacts/reading-pose-dom',
  ],
  [
    'the understanding checkbox of both panes',
    'reader-dom.yml',
    'node extension/scripts/understanding-focus-qa.mjs verify artifacts/understanding-dom',
  ],
  [
    'the Repository Wiki pane',
    'reader-dom.yml',
    'node extension/scripts/repository-return-qa.mjs verify artifacts/repository-pane-dom',
  ],
  [
    'the score of the measured health',
    'fallow.yml',
    'pnpm --dir extension health --merge "$RUNNER_TEMP/health-shards"',
  ],
  [
    'the compaction hook',
    'package.yml',
    'node --test .claude/restore-product-context.test.mjs',
  ],
]

for (const [check, workflowName, command] of PROVEN_BY_CI)
  // protects=a check that the exact-HEAD gate leaves to CI (Issue 562) stays there, on every pull request, so merge-pr.mjs asks for its run; fails_when=its command leaves the workflow or changes, or the workflow gets a path filter or loses its pull_request trigger; no_claim=a condition or continue-on-error added to its job or step, and that the command passes
  test(`every pull request runs ${check} in ${workflowName}, which the exact-HEAD gate no longer does`, async () => {
    // Arrange
    const workflow = await repositoryText(`.github/workflows/${workflowName}`)

    // Act
    const commands = runCommandsOf(workflow)
    const runsAlways = runsOnEveryPullRequest(workflow)

    // Assert
    assert.ok(commands.includes(command), `${workflowName} lacks: ${command}`)
    assert.equal(runsAlways, true)
  })

// Value: protects=the import-cycle check fails a new cycle: the script the Fallow workflow runs fails on findings beyond a baseline that holds no cycle; fails_when=a retake absorbs a cycle into the baseline, or the script loses --fail-on-findings or its baseline; why_new=Cycle 0062 pt2 task 20 (no new cycle may appear); seam=none; no_claim=that Fallow finds every cycle
test('a new import cycle fails the architecture script: its baseline holds no cycle', async () => {
  // Arrange
  const manifest = JSON.parse(await repositoryText('extension/package.json'))
  const baseline = JSON.parse(
    await repositoryText('extension/fallow-architecture-baseline.json'),
  )

  // Act
  const recordedCycles = {
    circular_dependencies: baseline.dead_code.circular_dependencies,
    re_export_cycles: baseline.dead_code.re_export_cycles,
    package_cycles: baseline.dead_code.package_cycles,
  }

  // Assert
  assert.equal(
    manifest.scripts.architecture,
    'fallow architecture --fail-on-findings --baseline fallow-architecture-baseline.json',
  )
  assert.deepEqual(recordedCycles, {
    circular_dependencies: [],
    re_export_cycles: [],
    package_cycles: [],
  })
})

// Value: protects=the sharded measured health run (Cycle 0094 task 11, decision D16; twelve shards since Issue 550): twelve shard jobs each run one share of the test files and upload their dumps, one merge job downloads every shard result and scores health, also after a failed shard; fails_when=a shard leaves the matrix, the command names a total of its own instead of the size of the matrix (the two can then differ), a shard job uploads under another name than the merge downloads, the merge is skipped after a failed shard (a skipped job reads as passing), or an artifact action is pinned by a tag instead of a full commit; why_new=Cycle 0094 task 11 (Discussion 185 step 2, eng review R7); seam=the text of .github/workflows/fallow.yml; no_claim=that GitHub runs the matrix or that the two coverage maps are equal (the merge job's own exit shows that)
test('the Fallow workflow measures health in twelve shards and merges them into one score, with artifact actions pinned to commits', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/fallow.yml')

  // Act
  const withoutComments = workflow
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')
  const usedActions = [
    ...withoutComments.matchAll(/uses: (actions\/[a-z-]+@\S+ # v[\d.]+)/g),
  ].map((match) => match[1])

  // Assert
  assert.match(
    withoutComments,
    /\n {8}shard: \[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12\]\n/,
  )
  assert.match(
    withoutComments,
    /health --shard \$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\} --out "\$RUNNER_TEMP\/health-shard"\n/,
  )
  assert.match(
    withoutComments,
    /name: health-shard-\$\{\{ matrix\.shard \}\}\n/,
  )
  assert.match(withoutComments, /pattern: health-shard-\*\n/)
  // A skipped merge job counts as passing for a required check, so it must run after a failed shard and refuse there itself.
  assert.match(
    withoutComments,
    /needs: \[health-shard\]\n {4}if: \$\{\{ !cancelled\(\) \}\}\n/,
  )
  assert.match(
    withoutComments,
    /run: pnpm --dir extension health --merge "\$RUNNER_TEMP\/health-shards"\n/,
  )
  assert.doesNotMatch(
    withoutComments,
    /--compare|--keep-coverage|health-single/,
  )
  assert.deepEqual(
    usedActions.filter((action) => action.includes('-artifact@')).toSorted(),
    [
      'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2',
      'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2',
    ],
  )
})

// protects=what the job that makes the VSIX checks before it uploads one: the compaction hook, the typed build, the emit comparison the Test jobs rely on, the version places and the package itself, and no suite of the script tests, which the exact-HEAD gate runs before every merge; fails_when=a command joins this job (the suite again, however it is written), leaves it, or changes its place; no_claim=that the commands pass or how long the job takes (its CI run shows both)
test('the package job checks the emit, the version places and the VSIX, and runs no suite of script tests', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/package.yml')

  // Act
  // The inline script that reads both receipts is named by its start; its text is no part of this pin.
  const commands = runCommandsOf(workflow).map((command) =>
    command.startsWith("node -e '") ? 'node -e' : command,
  )

  // Assert
  assert.deepEqual(commands, [
    'node --test .claude/restore-product-context.test.mjs',
    'pnpm --dir extension install --frozen-lockfile',
    'pnpm --dir extension build',
    'node extension/scripts/build-fast.mjs --check',
    'node extension/scripts/bump-version.mjs --check',
    'mkdir -p artifacts/packages',
    'node extension/scripts/package.mjs --out artifacts/packages/codebook.vsix > artifacts/packages/build-receipt.json',
    'node extension/scripts/check-package.mjs artifacts/packages/codebook.vsix > artifacts/packages/verification.json',
    'node -e',
    'cd artifacts/packages',
    'sha256sum codebook.vsix > SHA256SUMS',
  ])
})

// Value: protects=the owner's rule that every free local Fallow analysis runs in CI: audit gates the change against its base with the committed baselines, and flags, security, suppressions and audit decisions run beside it in one job's parallel steps and only report; fails_when=an analysis leaves the workflow, audit stops gating (a fallback after it, or a pipe to tee without the pipefail of an explicit bash shell) or loses its base or baselines, a reporting analysis can fail the job, or the analyses move into jobs of their own; why_new=Cycle 0073 dependency step (owner rule of 2026-11-02); Cycle 0177 added the decisions a change makes; the Fallow 4 update renamed the commands, kept what each step reports and dropped the similar-code step, which only ever reported its missing companion package; seam=the text of .github/workflows/fallow.yml; no_claim=that GitHub runs the parallel group, or what each analysis finds (CI shows those)
test('the Fallow workflow runs audit as a gate and flags, security, suppressions and audit decisions as reports, in parallel steps of one job', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/fallow.yml')
  const analysesJob = workflow.slice(workflow.indexOf('\n  analyses:\n'))

  // Act
  // Each step of the parallel group starts with `- name:` at ten spaces; its lines run to the next step.
  const parallelGroup = analysesJob.slice(analysesJob.indexOf('- parallel:'))
  const steps = Object.fromEntries(
    [
      ...parallelGroup.matchAll(
        /^ {10}- name: (.+)\n((?:(?! {10}- name: ).*\n?)*)/gm,
      ),
    ].map(([, name, body]) => [
      name,
      body
        .split('\n')
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n'),
    ]),
  )

  // Assert
  assert.match(analysesJob, /\n {10}fetch-depth: 0\n/)
  assert.match(
    analysesJob,
    /\n {6}FALLOW_AUDIT_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}\n/,
  )
  assert.deepEqual(Object.keys(steps), [
    'Run fallow audit',
    'Report fallow flags',
    'Report fallow security candidates',
    'Report fallow suppressions',
    'Report fallow audit decisions',
  ])
  assert.match(
    steps['Run fallow audit'],
    /fallow audit --dead-code-baseline fallow-dead-code-baseline\.json\s+--duplication-baseline fallow-dupes-baseline\.json --health-baseline fallow-health-baseline\.json/,
  )
  assert.doesNotMatch(steps['Run fallow audit'], /\|\|/)
  // A pipe to tee without pipefail would end with tee's status, so the gate needs the explicit bash shell.
  assert.match(steps['Run fallow audit'], /^ {12}shell: bash$/m)
  assert.match(steps['Run fallow audit'], /--max-crap 1000000000 /)
  assert.match(steps['Report fallow flags'], /fallow flags[^\n]*\|\|/)
  assert.match(
    steps['Report fallow security candidates'],
    /fallow security --candidates[^\n]*\|\|/,
  )
  assert.match(
    steps['Report fallow suppressions'],
    /fallow project suppressions[^\n]*\|\|/,
  )
  assert.match(
    steps['Report fallow audit decisions'],
    /fallow audit --decisions --base "\$FALLOW_AUDIT_BASE"[^\n]*\|\|/,
  )
})

// Value: protects=the mutation job's limits: it runs for pull requests only, ends within ten minutes with its own time budget well below that, compares with the pull request's base and fails on a low score; fails_when=the job runs on every push, may take longer than ten minutes, loses its base commit (a shallow clone) or the limit of its score, or passes whatever its script answers; why_new=the owner's request for a mutation job of at most ten minutes; seam=the text of .github/workflows/fallow.yml and of package.json; no_claim=how long a run takes on GitHub's runner (CI shows that)
test('the Fallow mutation job ends within ten minutes, runs for pull requests only and fails on a score below its limit', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/fallow.yml')
  const manifest = JSON.parse(await repositoryText('extension/package.json'))
  const start = workflow.indexOf('\n  mutation:\n')

  // Act
  const job = workflow
    .slice(start, workflow.indexOf('\n  analyses:\n', start))
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')

  // Assert
  assert.match(
    job,
    /\n {4}if: \$\{\{ github\.event_name == 'pull_request' \}\}\n/,
  )
  assert.match(job, /\n {4}runs-on: ubuntu-24\.04\n {4}timeout-minutes: 10\n/)
  assert.match(job, /\n {10}fetch-depth: 0\n/)
  assert.match(
    job,
    /\n {10}MUTATION_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \}\}\n/,
  )
  assert.deepEqual(
    [...job.matchAll(/^ +run: (.+)$/gm)].map((match) => match[1]),
    [
      'pnpm --dir extension mutation --base "$MUTATION_BASE" --budget-seconds 420 --min-score 55',
    ],
  )
  assert.doesNotMatch(job, /continue-on-error|matrix:/)
  assert.equal(
    manifest.scripts.mutation,
    'node scripts/build-fast.mjs && node scripts/run-mutation.mjs',
  )
})

// Value: protects=what fails `fallow audit` in CI: audit gates a finding only at the severity `error`, and Fallow 4 lowered these rules to `warn`, which it reports and passes; fails_when=a rule leaves `.fallowrc.json` or is lowered there, so a change may add an over-limit function, an unused class member, a second export of one name or an unresolved import with a green audit; why_new=the Fallow 4 update; seam=the real settings file; no_claim=what the audit finds (a throwaway violation of each kind showed that at the update)
test('the Fallow settings keep every rule that fails the audit at error', async () => {
  // Arrange
  const settings = await repositoryText('extension/.fallowrc.json')

  // Act
  const { rules, duplication } = JSON.parse(settings)

  // Assert
  assert.deepEqual(rules, {
    'duplicate-export': 'error',
    'dynamic-segment-name-conflict': 'error',
    'high-cognitive-complexity': 'error',
    'high-crap-score': 'error',
    'high-cyclomatic-complexity': 'error',
    'misconfigured-dependency-override': 'error',
    'route-collision': 'error',
    'unresolved-catalog-reference': 'error',
    'unresolved-import': 'error',
    'unused-class-member': 'error',
    'unused-enum-member': 'error',
  })
  // Fallow 4 leaves files it takes for tests and symlinks out of the clone search unless told otherwise.
  assert.deepEqual(duplication, {
    ignore: ['src/tests/**', 'scripts/**'],
    ignoreSymlinks: false,
    tests: { ignore: false },
  })
})

// Value: protects=the Bun server-launch test in every Test shard and in the split-files job: both jobs install Bun from an action pinned to a full commit at the version of .bun-version before any test runs, so `launchNodeServerBun.test.ts` finds a real Bun as a learner's PATH would and never the runner image's Bun or none; fails_when=a job runs the suite without installing Bun, installs it by a tag or a branch, reads the version elsewhere, or installs it only after the tests started; why_new=Cycle 0152 Task 5 (`loader: "bun"`); seam=the text of .github/workflows/test.yml and .bun-version; no_claim=that the action installs a working Bun (the test itself proves that on the runner)
test('both Test workflow jobs install the pinned Bun before they run tests', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')
  const bunVersion = await repositoryText('.bun-version')
  const jobs = workflow
    .split(/\n  (?=[\w-]+:\n)/)
    .filter((part) => /\n    steps:\n/.test(part))

  // Act
  // The position compared is the pinned install's own, so an unpinned setup-bun earlier in the job cannot stand in for it.
  const installs = jobs.map((job) =>
    /uses: oven-sh\/setup-bun@([0-9a-f]{40}) # v\d+\.\d+\.\d+\n\s+with:\n\s+bun-version-file: \.bun-version\n/.exec(
      job,
    ),
  )
  const installBeforeTests = jobs.map((job, index) => {
    const install = installs[index]?.index ?? -1
    const tests = job.search(/run: .*(?:test-shard\.mjs|split)/)
    return install !== -1 && tests !== -1 && install < tests
  })

  // Assert
  assert.equal(jobs.length, 2)
  assert.deepEqual(
    installs.map((install) => install !== null),
    [true, true],
  )
  assert.deepEqual(installBeforeTests, [true, true])
  assert.equal(bunVersion, '1.5.0\n')
})

/** The step that installs PHP 8.4 with Xdebug, pinned to a commit; it fails its job when an extension cannot be set up. */
const PHP_SETUP_STEP =
  /uses: shivammathur\/setup-php@[0-9a-f]{40} # \d+\.\d+\.\d+\n\s+with:\n\s+php-version: '8\.4'\n\s+extensions: opcache, pcntl, posix\n\s+coverage: xdebug\n\s+tools: none\n\s+env:\n\s+fail-fast: true\n/

// Value: protects=the tests of the PHP debugger with a real PHP and Xdebug in every Test shard and in the split-files job, which are skipped by name without one; fails_when=a job runs the suite without installing PHP 8.4 with Xdebug, installs it by a tag or a branch or only after the tests started, or goes on when the PHP it got has no Xdebug 3 (the shards would then read green with those tests skipped); no_claim=that the action installs a working Xdebug (the check step and the tests show that on the runner)
test('both Test workflow jobs install PHP with Xdebug and check it before they run tests', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/test.yml')
  const jobs = workflow
    .split(/\n  (?=[\w-]+:\n)/)
    .filter((part) => /\n    steps:\n/.test(part))

  // Act
  const places = jobs.map((job) => [
    job.search(PHP_SETUP_STEP),
    job.search(
      /run: \|\n\s+php -r 'exit\(PHP_VERSION_ID >= 80400 && version_compare\(\(string\) phpversion\("xdebug"\), "3\.0", ">="\) \? 0 : 1\);'\n/,
    ),
    job.search(/run: .*test-shard\.mjs/),
  ])

  // Assert
  assert.equal(jobs.length, 2)
  for (const [install, check, tests] of places) {
    assert.notEqual(install, -1)
    assert.ok(install < check)
    assert.ok(check < tests)
  }
})

// Value: protects=the measured health of the code of the PHP debugger, which only the tests with a real PHP reach; fails_when=a health shard measures without installing PHP 8.4 with Xdebug, so those tests are skipped by name and their code is scored as untested; no_claim=the shards' coverage
test('the Fallow health shards install PHP with Xdebug before they measure the suite', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/fallow.yml')
  const shardJob = workflow.slice(
    workflow.indexOf('\n  health-shard:\n'),
    workflow.indexOf('\n  health-merge:\n'),
  )

  // Act
  const install = shardJob.search(PHP_SETUP_STEP)
  const measure = shardJob.indexOf('run: pnpm --dir extension health --shard')

  // Assert
  assert.notEqual(install, -1)
  assert.notEqual(measure, -1)
  assert.ok(install < measure)
})

// Value: protects=the measured health shards, which run every compiled test file under coverage, install the pinned Bun before they measure, so the Bun server-launch test runs there too; fails_when=the health-shard job measures without installing Bun or installs it unpinned; why_new=Cycle 0152 Task 5; seam=the text of .github/workflows/fallow.yml; no_claim=the shards' coverage
test('the Fallow health shards install the pinned Bun before they measure the suite', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/fallow.yml')
  const shardJob = workflow.slice(
    workflow.indexOf('\n  health-shard:\n'),
    workflow.indexOf('\n  health-merge:\n'),
  )

  // Act
  const install = shardJob.search(
    /uses: oven-sh\/setup-bun@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+bun-version-file: \.bun-version\n/,
  )
  const measure = shardJob.indexOf('run: pnpm --dir extension health --shard')

  // Assert
  assert.notEqual(install, -1)
  assert.notEqual(measure, -1)
  assert.ok(install < measure)
})

// Value: protects=the stress experiment's workflow (Cycle 0155 task 2, decision O2 of Issue 388): it starts only for a push to a `stress/**` branch or by hand, its stress jobs start only from the plan its first job checked, install the dependencies with the shared prepare action alone before they build (as the Fallow health shards do: a restored node_modules cache needs a secret-named cache input that the pre-gate secrets check refuses, and only the owner changes that policy), install the pinned Bun before the stress, collect V8 coverage when the plan asks for it, and every job keeps its failed runs' logs and report also after failed runs; fails_when=a pull_request or main trigger is added (every pull request would then wait for up to twenty stress jobs, and merge-pr.mjs would require the workflow's run), the matrix is not the checked plan's, a stress job restores extension/node_modules from a cache again or builds before the prepare action, Bun is installed unpinned or after the stress, the coverage mode sets no NODE_V8_COVERAGE, the stress step's pipe to tee runs without the pipefail of an explicit bash shell (a failed stress would then read as passed), or the upload is skipped after failed runs or pinned by a tag; why_new=Cycle 0155 task 2; seam=the text of .github/workflows/stress-ci.yml; no_claim=that GitHub runs the matrix, or that a stress run reproduces a failure (the experiment's runs show both)
test('the Stress workflow starts only for a push to a stress branch or by hand, runs the plan its first job checked and keeps every job’s failed runs', async () => {
  // Arrange
  const workflow = await repositoryText('.github/workflows/stress-ci.yml')
  // The comment lines explain the keys and are no setting.
  const settings = workflow
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n')
  const triggers = /^on:\n((?: {2}.*\n)+)/m.exec(settings)?.[1] ?? ''
  const stressJob = settings.slice(settings.indexOf('\n  stress:\n'))

  // Act
  const events = [...triggers.matchAll(/^ {2}([a-z_]+):/gm)].map(
    ([, event]) => event,
  )
  const prepare = stressJob.indexOf('uses: ./.github/actions/prepare\n')
  const build = stressJob.indexOf('run: node scripts/build-fast.mjs\n')
  const bunInstall = stressJob.search(
    /uses: oven-sh\/setup-bun@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+bun-version-file: \.bun-version\n/,
  )
  const stressRun = stressJob.indexOf('node scripts/stress-tests.mjs')
  const stressStep = stepLines(workflow, 'Stress the planned test files')
  const [uploadName, uploadCondition, uploadAction] = stepLines(
    workflow,
    "Keep the failed runs' logs and the report",
  )

  // Assert
  assert.deepEqual(events, ['push', 'workflow_dispatch'])
  assert.match(triggers, /^ {2}push:\n {4}branches: \['stress\/\*\*'\]\n/)
  assert.match(stressJob, /\n {4}needs: plan\n/)
  assert.match(
    stressJob,
    /\n {8}job: \$\{\{ fromJSON\(needs\.plan\.outputs\.jobs\) \}\}\n/,
  )
  assert.equal(stressJob.includes('path: extension/node_modules'), false)
  assert.notEqual(prepare, -1)
  assert.ok(prepare < build)
  assert.notEqual(bunInstall, -1)
  assert.notEqual(stressRun, -1)
  assert.ok(build < stressRun)
  assert.ok(bunInstall < stressRun)
  assert.equal(stressStep.includes('shell: bash'), true)
  assert.equal(
    stressStep.includes('export NODE_V8_COVERAGE="$RUNNER_TEMP/v8-coverage"'),
    true,
  )
  assert.equal(
    stressStep.includes(
      'node scripts/stress-tests.mjs --runs "$STRESS_RUNS" --concurrency "$STRESS_CONCURRENCY" --failures "$RUNNER_TEMP/stress/failures" "${files[@]}" 2>&1 | tee "$RUNNER_TEMP/stress/stress-report.txt" || status=$?',
    ),
    true,
  )
  assert.equal(uploadName, "- name: Keep the failed runs' logs and the report")
  assert.equal(uploadCondition, 'if: always()')
  assert.match(
    uploadAction ?? '',
    /^uses: actions\/upload-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
  )
})
