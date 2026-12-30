import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { Module, createRequire, isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** How long the packaged Wiki page worker may take for its small check page: the reader's own deadline, as a slow runner may start the worker slowly. */
const PACKAGED_PAGE_WORKER_DEADLINE_MS = 10_000

/** How long the Node process that loads the packaged request-context preload or baseline switch, or parses the Bun bootstrap, may run: it only starts and reads one file, so this leaves a slow runner the room the page worker gets. */
const PACKAGED_PROCESS_DEADLINE_MS = 10_000

/** What the preload's own process evaluates once the preload has loaded: the type of the request-context holder the preload installs (`globalThis[Symbol.for('codebook.request')]`, `src/runtimeSupport/requestContextHolder.ts`), `object` once it is there. */
const REQUEST_CONTEXT_HOLDER_PROBE =
  "process.stdout.write(typeof globalThis[Symbol.for('codebook.request')])"

/** Prints what the packaged served-request preload says outside a request. */
const SERVED_REQUEST_PROBE =
  "process.stdout.write(globalThis[Symbol.for('codebook.served-request')].describe())"

/** A preload the isolated load requires before the packaged baseline switch: it wraps `setFlagsFromString` of `node:v8`, which the switch calls, and records each flag it is given under `globalThis[Symbol.for('codebook.package.v8Flags')]`. */
const V8_FLAG_RECORDER = [
  "const v8 = require('node:v8')",
  'const setFlags = v8.setFlagsFromString',
  "const recordedFlags = (globalThis[Symbol.for('codebook.package.v8Flags')] = [])",
  'v8.setFlagsFromString = (flags) => {',
  '  recordedFlags.push(flags)',
  '  setFlags(flags)',
  '}',
].join('\n')

/** The entry the isolated load runs after the packaged baseline switch, as the learner's code would run: it prints the flags {@link V8_FLAG_RECORDER} recorded, then the file names of every `process.execArgv` entry, `require.cache` key and resolved path in `Module._pathCache` whose last path segment is the switch's file, `baselineTierOff.js`, all empty once the switch erased its own trace. Only the last segment counts, so a temporary folder whose name holds the word (`TMPDIR=/tmp/baselineTierOff-ci`) puts no recorder or probe path on the list; their own file names name no switch. */
const BASELINE_SWITCH_PROBE = [
  "const { basename } = require('node:path')",
  "const namesSwitch = (entry) => basename(entry) === 'baselineTierOff.js'",
  'process.stdout.write(',
  '  JSON.stringify({',
  "    flags: globalThis[Symbol.for('codebook.package.v8Flags')],",
  '    execArgv: process.execArgv.filter(namesSwitch).map((entry) => basename(entry)),',
  '    requireCache: Object.keys(require.cache).filter(namesSwitch).map((key) => basename(key)),',
  "    resolvedPaths: Object.values(require('node:module')._pathCache).filter(namesSwitch).map((file) => basename(file)),",
  '  }),',
  ')',
].join('\n')

/** Fixed low-entropy token name used only by {@link loadBuiltExtension}'s isolated probe of the packaged `dist/nodeNativeTestBootstrap.js` bundle. */
const PACKAGED_NODE_NATIVE_WINDOW_PROBE_ID = '0123456789abcdef'

/** Probe run after `--import dist/nodeNativeTestBootstrap.js` outside the checkout: confirms the env variable was deleted and the keyed window reader reports `{ phase: 'outside', registrationsCount: 0 }`. */
const NODE_NATIVE_TEST_BOOTSTRAP_PROBE = [
  `const reader = globalThis['__codebookNodeNativeTestWindow_${PACKAGED_NODE_NATIVE_WINDOW_PROBE_ID}']`,
  'const state = typeof reader === "function" ? reader() : null',
  'process.stdout.write(JSON.stringify({',
  '  envDeleted: !("CODEBOOK_NODE_NATIVE_TEST_WINDOW" in process.env),',
  '  phase: state?.phase ?? null,',
  '  registrations: state?.registrationsCount ?? null,',
  '}))',
].join('\n')

/** Probe run after `--require dist/<name>.js` outside the checkout, as a Jest or Mocha run loads its preload: what the file leaves for the runner that asks for it again, and whether it took its variables away. */
const packageTestRunnerProbe = (name) =>
  [
    `const left = require(require('node:path').join(process.cwd(), 'dist/${name}.js'))`,
    `const reader = globalThis['__codebookNodeNativeTestWindow_${PACKAGED_NODE_NATIVE_WINDOW_PROBE_ID}']`,
    'process.stdout.write(JSON.stringify({',
    '  left: typeof left,',
    '  phase: reader?.().phase ?? null,',
    '  variables: Object.keys(process.env).filter((key) => key.startsWith("CODEBOOK_")),',
    '}))',
  ].join('\n')

/** Probe checking that `dist/nodeNativeTestReporter.js` exports a callable async-generator function under both CJS `require` and ESM `import()` (as Node 24's `--test-reporter=<fileUrl>` loads it). */
const NODE_NATIVE_TEST_REPORTER_PROBE = [
  "const { pathToFileURL } = require('node:url')",
  "const { join } = require('node:path')",
  "const target = join(process.cwd(), 'dist/nodeNativeTestReporter.js')",
  'const cjsExport = require(target)',
  'import(pathToFileURL(target).href).then((esm) => {',
  '  process.stdout.write(JSON.stringify({ cjs: typeof cjsExport, esmDefault: typeof esm.default }))',
  '})',
].join('\n')

/** The file whose lines the probe's figure shows, one of them with a value that reads as a secret. */
const WIKI_FIGURE_SOURCE = [
  'export function open(user) {',
  "  const token = 'low-entropy-sample'",
  '  if (!user) return false',
  '  const page = home',
  '  return page',
  '}',
  '',
].join('\n')
/** Renders one Wiki page with a figure by the packaged publisher, in the package's folder, and prints which line stands beside each number: the value of line 2 must be hidden, which needs the packaged `dist/wikiFigureSource.js`. */
const WIKI_FIGURE_PROBE = [
  "import { createHash } from 'node:crypto'",
  "import { writeFile } from 'node:fs/promises'",
  "import { join } from 'node:path'",
  "import { renderWikiPages } from './skills/codebook/render-wiki.mjs'",
  `const source = ${JSON.stringify(WIKI_FIGURE_SOURCE)}`,
  "await writeFile('figure.ts', source)",
  "const callout = (line, has) => ({ line, has, text: 'Why line ' + line + ' is here.' })",
  "const records = [{ id: 'open', kind: 'numbered-callouts', title: 'Open', point: 'It opens.', code: { path: 'figure.ts', line: 1, endLine: 6 }, callouts: [callout(1, 'function open'), callout(3, 'if (!user)'), callout(5, 'return page')] }]",
  "const page = { path: 'index.html', title: 'Open', section: 'Guide', sources: [{ path: 'figure.ts', line: 1 }], outline: [], contentHtml: '<figure data-codebook-explainer=\"open\"></figure>', explainers: { version: 1, records } }",
  "const manifest = { readerVersion: 2, generated: { at: '2026-12-26T00:00:00Z' }, pages: [page], includedSources: [{ path: 'figure.ts', sha256: createHash('sha256').update(source).digest('hex') }] }",
  "const { pages } = await renderWikiPages(manifest, { projectRoot: process.cwd(), outputDirectory: join(process.cwd(), 'no-wiki') })",
  'const lines = [...pages.get(\'index.html\').matchAll(/data-line="2"[^>]*>([^<]*)/g)].map(([, text]) => text.trim())',
  'process.stdout.write(JSON.stringify(lines))',
].join('\n')

/**
 * Runs one Node process on a file of the extracted package, in that folder and with an empty environment (plus optional probe variables), and says how it ended.
 * Why it exists: the request-context preload, the baseline switch, the Node-native test preload/reporter and the Bun bootstraps run in a learner's process (`node --import`, `node --require`, `node --test-reporter`, `bun --preload`), never in the package build's, so each is checked in a fresh process; the empty environment keeps a caller's `NODE_OPTIONS` from adding output.
 * Called by {@link loadBuiltExtension}.
 * @param nodeArguments - Node's arguments for the isolated check.
 * @param directory - The extracted package outside the checkout, the process's working directory.
 * @param env - Explicit environment variables (empty by default so `NODE_OPTIONS` never leaks).
 * @returns How the process ended, with everything it printed:
 * - `code: 0` after a clean exit;
 * - `code` the exit code after a failed one, or the signal's name (`SIGKILL`) when the deadline ended it.
 * @example
 * await runPackagedNode(['--check', '/tmp/load/dist/bunInspectorBootstrap.js'], '/tmp/load') // => { code: 0, stdout: '', stderr: '' }
 */
function runPackagedNode(nodeArguments, directory, env = {}) {
  return new Promise((resolve) =>
    execFile(
      process.execPath,
      nodeArguments,
      {
        cwd: directory,
        env,
        timeout: PACKAGED_PROCESS_DEADLINE_MS,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (error.code ?? error.signal) : 0,
          stdout,
          stderr,
        }),
    ),
  )
}

/**
 * Loads this build's byte-verified VSIX entries outside the checkout, as a learner's server and an installed editor would: the node request-context preload and the baseline switch in a fresh Node each (the switch behind a recorder of the V8 flags it sets, before a probe of the trace it leaves), the syntax of the Bun inspector bootstrap, the Bun script ESM bootstrap and the Bun test bootstrap, a page with a figure that the Wiki publisher draws in a fresh Node with the shipped reading of source files, then the extension's bundle and the Wiki page worker, which it runs on one page.
 * Why it exists: the VSIX ships esbuild bundles that no test imports (the tests import the compiler's output), so a bundle that throws at load would otherwise reach only native QA. Called by {@link buildPackage} once the archive's content is verified; never by the standalone checker, which runs no code of the archive it checks.
 * @param entries - The VSIX entries by archive path (`extension/dist/extension.js`, …), as {@link readVsixEntries} returns them.
 * @returns The receipt's isolated-load fields, each `true`.
 * @throws The first check that fails: an `AssertionError` naming the file (for the preload and the bootstrap its diff shows what their process printed), or the error the extension's bundle threw while it loaded.
 * @example
 * await loadBuiltExtension(verifiedEntries) // => { isolatedModuleLoad: true, isolatedWikiPageWorker: true, isolatedNodeRequestContextPreload: true, isolatedBaselineTierOffPreload: true, bunInspectorBootstrapParses: true, bunScriptBootstrapParses: true, bunTestBootstrapParses: true, isolatedWikiFigure: true }
 */
export async function loadBuiltExtension(entries) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-installed-load-')),
    nativeRequire = createRequire(import.meta.url)
  try {
    for (const [file, content] of entries) {
      if (!file.startsWith('extension/')) continue
      const destination = join(directory, file.slice('extension/'.length))
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, content)
    }
    // A node or tsx server run imports the shipped preload into the learner's Node before the server's entry (`node --import`): it must load in a fresh Node, print nothing and leave the request-context holder defined.
    const preload = await runPackagedNode(
      [
        '--import',
        pathToFileURL(join(directory, 'dist/nodeRequestContext.js')).href,
        '-e',
        REQUEST_CONTEXT_HOLDER_PROBE,
      ],
      directory,
    )
    // The assertion's diff below its sentence shows what the process printed.
    assert.deepEqual(
      preload,
      { code: 0, stdout: 'object', stderr: '' },
      'The packaged node request-context preload did not load cleanly in a fresh Node outside the checkout, or left no request-context holder.',
    )
    assert.deepEqual(
      await runPackagedNode(
        [
          '--import',
          pathToFileURL(join(directory, 'dist/servedRequest.js')).href,
          '-e',
          SERVED_REQUEST_PROBE,
        ],
        directory,
      ),
      { code: 0, stdout: 'none', stderr: '' },
      'The packaged served-request preload did not load cleanly in a fresh Node outside the checkout, or does not say which request is served.',
    )
    // A node or tsx launch requires the shipped baseline switch into the learner's Node before every other module (`node --require`): in a fresh Node it must set V8's `--no-sparkplug` flag, print nothing and leave no trace the learner's code reads: no `--require` in `process.execArgv`, no module in `require.cache`, no resolution in `Module._pathCache`. The recorder and the probe are files, not `-e` text, which `process.execArgv` would hold, and neither name names the switch.
    const recorderPath = join(directory, 'v8-flag-recorder.cjs'),
      probePath = join(directory, 'switch-probe.cjs')
    await writeFile(recorderPath, V8_FLAG_RECORDER)
    await writeFile(probePath, BASELINE_SWITCH_PROBE)
    const baselineSwitch = await runPackagedNode(
      [
        '--require',
        recorderPath,
        '--require',
        join(directory, 'dist/baselineTierOff.js'),
        probePath,
      ],
      directory,
    )
    // The assertion's diff below its sentence shows what the process printed.
    assert.deepEqual(
      baselineSwitch,
      {
        code: 0,
        stdout:
          '{"flags":["--no-sparkplug"],"execArgv":[],"requireCache":[],"resolvedPaths":[]}',
        stderr: '',
      },
      'The packaged baseline switch did not load cleanly in a fresh Node outside the checkout, did not set --no-sparkplug, or left its trace in process.execArgv, require.cache or Module._pathCache.',
    )
    // A `loader: "bun"` server run preloads the shipped bootstrap into the learner's Bun (`bun --preload`); the package job (package.yml) installs no Bun, so the bundle is only parsed here.
    const bootstrap = await runPackagedNode(
      ['--check', join(directory, 'dist/bunInspectorBootstrap.js')],
      directory,
    )
    assert.deepEqual(
      bootstrap,
      { code: 0, stdout: '', stderr: '' },
      'The packaged Bun inspector bootstrap does not parse.',
    )
    // A `loader: "bun"` script run preloads the shipped ESM bootstrap into the learner's Bun (`bun --preload`); the package job installs no Bun, so the bundle is only parsed here.
    const scriptBootstrap = await runPackagedNode(
      ['--check', join(directory, 'dist/bunScriptBootstrap.mjs')],
      directory,
    )
    assert.deepEqual(
      scriptBootstrap,
      { code: 0, stdout: '', stderr: '' },
      'The packaged Bun script bootstrap does not parse.',
    )
    // An `adapter: "bun-test"` test run preloads the shipped test bootstrap into the learner's `bun test`; it is only parsed here, for the same reason.
    const testBootstrap = await runPackagedNode(
      ['--check', join(directory, 'dist/bunTestBootstrap.js')],
      directory,
    )
    assert.deepEqual(
      testBootstrap,
      { code: 0, stdout: '', stderr: '' },
      'The packaged Bun test bootstrap does not parse.',
    )
    // An `adapter: "node-native"` test run imports dist/nodeNativeTestBootstrap.js into the learner's Node 24+ process (`--import`), deletes its env variable, and installs the keyed window reader.
    const nodeNativeBootstrap = await runPackagedNode(
      [
        '--import',
        pathToFileURL(join(directory, 'dist/nodeNativeTestBootstrap.js')).href,
        '-e',
        NODE_NATIVE_TEST_BOOTSTRAP_PROBE,
      ],
      directory,
      {
        CODEBOOK_NODE_NATIVE_TEST_WINDOW: PACKAGED_NODE_NATIVE_WINDOW_PROBE_ID,
      },
    )
    assert.deepEqual(
      nodeNativeBootstrap,
      {
        code: 0,
        stdout: '{"envDeleted":true,"phase":"outside","registrations":0}',
        stderr: '',
      },
      'The packaged Node-native test bootstrap did not load cleanly in a fresh Node outside the checkout.',
    )
    // An `adapter: "node-native"` test run loads dist/nodeNativeTestReporter.js via `--test-reporter=<fileUrl>`, which requires a callable function export.
    const nodeNativeReporter = await runPackagedNode(
      ['-e', NODE_NATIVE_TEST_REPORTER_PROBE],
      directory,
    )
    assert.deepEqual(
      nodeNativeReporter,
      {
        code: 0,
        stdout: '{"cjs":"function","esmDefault":"function"}',
        stderr: '',
      },
      'The packaged Node-native test reporter did not load as a callable reporter function outside the checkout.',
    )
    // A Jest or Mocha test run requires its preload into the learner's Node, and the runner then takes a function from the same file.
    for (const name of ['jestTestBootstrap', 'mochaTestBootstrap']) {
      const preload = await runPackagedNode(
        [
          '--require',
          join(directory, `dist/${name}.js`),
          '-e',
          packageTestRunnerProbe(name),
        ],
        directory,
        {
          CODEBOOK_NODE_NATIVE_TEST_WINDOW:
            PACKAGED_NODE_NATIVE_WINDOW_PROBE_ID,
          CODEBOOK_TEST_RUNNER_SETUP: JSON.stringify({
            report: join(directory, 'report.ndjson'),
            runnerModule: 'the-runner-of-the-project',
          }),
        },
      )
      assert.deepEqual(
        preload,
        {
          code: 0,
          stdout: '{"left":"function","phase":"outside","variables":[]}',
          stderr: '',
        },
        `The packaged ${name} did not load as a preload that leaves a function outside the checkout.`,
      )
    }
    // Mocha's launcher is asked for its command with this preload, which answers a start of a process with that command.
    const commandProbe = await runPackagedNode(
      [
        '--require',
        join(directory, 'dist/mochaCommandProbe.js'),
        '-e',
        "require('node:child_process').spawn('node', ['--flag', 'cli.js'])",
      ],
      directory,
      { CODEBOOK_MOCHA_COMMAND_ANSWER: join(directory, 'command.json') },
    )
    assert.deepEqual(
      [
        commandProbe,
        await readFile(join(directory, 'command.json'), 'utf8').catch(
          () => 'no answer',
        ),
      ],
      [{ code: 0, stdout: '', stderr: '' }, '["--flag","cli.js"]'],
      "The packaged Mocha command probe did not answer a launcher's command.",
    )
    // The Wiki publisher runs in the learner's own Node from the installed folder and hides possible secrets in a figure's lines with the extension's own reading of source files, which ships as a bundle of its own.
    await writeFile(join(directory, 'figure-probe.mjs'), WIKI_FIGURE_PROBE)
    const wikiFigure = await runPackagedNode(
      [join(directory, 'figure-probe.mjs')],
      directory,
    )
    assert.deepEqual(
      wikiFigure,
      { code: 0, stdout: '["const token = [masked]"]', stderr: '' },
      'The packaged Wiki publisher did not draw a figure with its possible secrets hidden outside the checkout.',
    )
    // An editor may copy the skill's folder alone and have the chat run the publisher there.
    const alone = join(directory, 'skill-alone')
    await cp(
      join(directory, 'skills/codebook'),
      join(alone, 'skills/codebook'),
      { recursive: true },
    )
    await writeFile(join(alone, 'figure-probe.mjs'), WIKI_FIGURE_PROBE)
    const figureOfSkillAlone = await runPackagedNode(
      [join(alone, 'figure-probe.mjs')],
      alone,
    )
    assert.deepEqual(
      figureOfSkillAlone,
      { code: 0, stdout: '["const token = [masked]"]', stderr: '' },
      'The packaged Wiki publisher did not draw a figure from a copy of the skill folder alone.',
    )
    /** Compiles one bundled file of the extracted package with a require that finds only the editor and Node's own modules. */
    const loadIsolated = async (file) => {
      const filename = join(directory, file),
        loaded = new Module(filename)
      loaded.filename = filename
      loaded.paths = []
      // No fallback can discover node_modules, sibling experiments or development output.
      loaded.require = (name) => {
        if (name === 'vscode') return {}
        if (isBuiltin(name)) return nativeRequire(name)
        throw new Error(`Installed bundle requested external module: ${name}`)
      }
      loaded._compile(await readFile(filename, 'utf8'), filename)
      return loaded.exports
    }
    const extension = await loadIsolated('dist/extension.js')
    assert.equal(typeof extension.activate, 'function')
    assert.equal(typeof extension.deactivate, 'function')
    // The Wiki reader's page worker: its module starts a worker thread on the extracted dist/wikiPageWorker.js, which prepares one page with a refused and a Codebook address.
    const pageWorker = await loadIsolated('dist/wikiPageWorker.js')
    assert.deepEqual(
      await pageWorker.servedWikiPageOffThread(
        '<body><a href="vscode://file/x">x</a><a href="vscode://laststance.codebook/source?root=%2Fr&amp;path=a.ts">s</a></body>',
        {
          editorScheme: 'cursor',
          clientAddress: '/w/t/codebook-qa.js',
          publication: undefined,
        },
        {
          deadlineMs: PACKAGED_PAGE_WORKER_DEADLINE_MS,
          signal: new AbortController().signal,
        },
      ),
      {
        state: 'served',
        html: '<body><a data-codebook-unlinked="vscode://file/x">x</a><a href="cursor://laststance.codebook/source?root=%2Fr&amp;path=a.ts">s</a><script src="/w/t/codebook-qa.js"></script></body>',
      },
      'The packaged Wiki page worker did not prepare a page outside the checkout.',
    )
    return {
      isolatedModuleLoad: true,
      isolatedWikiPageWorker: true,
      isolatedNodeRequestContextPreload: true,
      isolatedBaselineTierOffPreload: true,
      bunInspectorBootstrapParses: true,
      bunScriptBootstrapParses: true,
      bunTestBootstrapParses: true,
      isolatedNodeNativeTestBootstrap: true,
      isolatedNodeNativeTestReporter: true,
      isolatedWikiFigure: true,
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
