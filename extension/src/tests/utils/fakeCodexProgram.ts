// A stand-in for the program of the Codex extension and the folders it works on, for the tests of the Codex setup: no test ever runs the real program or reads the learner's own ~/.codex.

import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { codexConfigPath, type CodexPlace } from '../../codexMcpEntry'

import { removeTestFolder } from './removeTestFolder'

/** One command the stand-in ran. */
export interface FakeCodexCall {
  args: string[]
  cwd: string
  /** The `CODEX_HOME` it was given; absent for none. */
  codexHome?: string
}

/** How the stand-in fails, read at each command. */
interface FakeCodexFailures {
  /** `add` writes nothing and exits with this code, 0 included. */
  addNothing?: number
  /** `add` writes the entry and exits with 1 then. */
  failAfterAdd?: boolean
  /** `add` runs, and another program then writes this text over the whole file. */
  overwrittenWith?: string
  /** `add` writes this line into the entry, too, as a newer Codex may. */
  addedLine?: string
  /** `remove` changes nothing and exits 0. */
  removeNothing?: boolean
  /** Every command but `--version` prints this text and exits with 1. */
  failWith?: string
  /** `get` prints this text and exits with 1. */
  failGet?: string
}

/**
 * The stand-in's text. What it does to `config.toml` is what the real program did (0.180.0-alpha.5.1, run with folders of its own): `add` replaces the whole table of a server of that name without a question, with its subtables, and keeps every other line but the comments that stand directly above one of these tables, blank lines between or not, which go with it as those inside it do (a comment after the last value of a table belongs to what follows, or to the end of the file, and stays); `remove` of an unknown name exits 0; `get` exits 1 for a missing server and for a broken file, whose line it prints; line ends become `\n`; a link is followed; `CODEX_HOME` has to name a folder. It edits the table form alone, `[mcp_servers.codebook]`, which is the one it writes.
 * @param log - Where each call is noted.
 * @param failures - The file with the {@link FakeCodexFailures}.
 */
const programText = (log: string, failures: string): string =>
  `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const { parse } = require(${JSON.stringify(require.resolve('smol-toml'))})
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), codexHome: process.env.CODEX_HOME }) + '\\n')
if (args[0] === '--version') { console.log('codex-cli 0.180.0'); process.exit(0) }
const failures = JSON.parse(fs.readFileSync(${JSON.stringify(failures)}, 'utf8'))
const fail = (text) => { console.log(text); console.error(text); process.exit(1) }
if (failures.failWith) fail(failures.failWith)
const home = process.env.CODEX_HOME || path.join(process.env.HOME, '.codex')
if (process.env.CODEX_HOME && !fs.existsSync(home)) fail('CODEX_HOME points to a path that does not exist')
const file = path.join(home, 'config.toml')
const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replaceAll('\\r\\n', '\\n') : ''
const read = (toml) => { try { return parse(toml) } catch (error) { fail('failed to load configuration: ' + error.message + toml) } }
const document = read(text)
const write = (next) => {
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(fs.existsSync(file) ? fs.realpathSync(file) : file, next)
}
// The lines without the server's tables and without the comments that Codex drops with them, and the comments at the end of the file, which no table owns.
const withoutServer = () => {
  let isServer = false
  let comments = []
  const kept = []
  for (const line of text.split('\\n')) {
    if (/^\\s*(#|$)/.test(line)) { comments.push(line); continue }
    if (line.startsWith('[')) isServer = /^\\[mcp_servers\\.codebook[.\\]]/.test(line)
    if (!isServer) kept.push(...comments, line)
    comments = []
  }
  return { kept: kept.join('\\n'), end: comments.join('\\n').trimEnd() }
}
const [, verb] = args
if (verb === 'add') {
  if (failures.addNothing !== undefined) process.exit(failures.addNothing)
  const [command, ...rest] = args.slice(args.indexOf('--') + 1)
  const { kept, end } = withoutServer()
  const entry = ['[mcp_servers.codebook]', 'command = ' + JSON.stringify(command), 'args = [' + rest.map((argument) => JSON.stringify(argument)).join(', ') + ']', failures.addedLine]
  write((kept ? kept + '\\n\\n' : '') + [...entry, end].filter(Boolean).join('\\n') + '\\n')
  if (failures.overwrittenWith) write(failures.overwrittenWith)
  console.log("Added global MCP server 'codebook'.")
  process.exit(failures.failAfterAdd ? 1 : 0)
}
if (verb === 'remove') {
  if (!failures.removeNothing && document.mcp_servers?.codebook) {
    const { kept, end } = withoutServer()
    write([kept, end].filter(Boolean).join('\\n') + '\\n')
  }
  process.exit(0)
}
if (failures.failGet) fail(failures.failGet)
const project = path.join(process.cwd(), '.codex', 'config.toml')
const inProject = fs.existsSync(project) ? read(fs.readFileSync(project, 'utf8')).mcp_servers?.codebook : undefined
const inHome = document.mcp_servers?.codebook
if (!inHome && !inProject) fail("No MCP server named 'codebook' found.")
const { enabled = true, command, args: serverArgs = [], env = null } = { ...inHome, ...inProject }
console.log(JSON.stringify({ name: 'codebook', enabled, disabled_reason: null, transport: { type: 'stdio', command, args: serverArgs, env } }))
`

/**
 * Makes a home folder, a private storage of Codebook and a Codex extension folder with the stand-in, all removed with the test.
 * @param context - The test.
 * @param codexHome - A folder below the test's own that `CODEX_HOME` names; the home folder's `.codex` when left out.
 * @returns The folders, and what a test reads and changes: `config` and `setConfig` for the text of `config.toml`, `calls` for the `mcp` commands that ran, `fail` for the stand-in's failures, `record` for what Codebook wrote down.
 * @example const codex = await createFakeCodex(context) // codex.place.configPath => '<home>/.codex/config.toml'
 */
export async function createFakeCodex(
  context: { after: (callback: () => Promise<void>) => void },
  codexHome?: string,
) {
  // The real path, by which Codebook's record names a config.toml.
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-codex-')),
  )
  context.after(() => removeTestFolder(directory))
  const homeRoot = join(directory, 'home'),
    storageRoot = join(directory, 'storage'),
    codexExtensionPath = join(directory, 'openai.chatgpt-26.1218.102019'),
    program = join(codexExtensionPath, 'bin', 'macos-aarch64', 'codex'),
    log = join(directory, 'calls.log'),
    failures = join(directory, 'failures.json'),
    recordPath = join(storageRoot, 'codex-mcp', 'entry.json')
  for (const folder of [homeRoot, storageRoot, dirname(program)])
    await mkdir(folder, { recursive: true })
  await writeFile(log, '')
  await writeFile(failures, '{}')
  await writeFile(program, programText(log, failures), { mode: 0o755 })
  const place: CodexPlace = {
    homeRoot,
    configPath: codexConfigPath(
      codexHome === undefined ? undefined : join(directory, codexHome),
      homeRoot,
    ),
  }
  /** Every command that ran, with the look at the version. @example await allCalls() // => [{ args: ['--version'], cwd: '…' }] */
  const allCalls = async (): Promise<FakeCodexCall[]> =>
    (await readFile(log, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as FakeCodexCall)
  return {
    directory,
    homeRoot,
    storageRoot,
    codexExtensionPath,
    program,
    place,
    allCalls,
    /** The `mcp` commands that ran, by their verb. */
    verbs: async (): Promise<string[]> =>
      (await allCalls())
        .filter(({ args }) => args[0] === 'mcp')
        .map(({ args }) => args[1]!),
    config: (path = place.configPath) => readFile(path, 'utf8'),
    setConfig: async (text: string, path = place.configPath): Promise<void> => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text)
    },
    fail: (how: FakeCodexFailures): Promise<void> =>
      writeFile(failures, JSON.stringify(how)),
    recordPath,
    /** What Codebook wrote down; `undefined` when it keeps no record. */
    record: (): Promise<unknown> =>
      readFile(recordPath, 'utf8').then(
        (text) => JSON.parse(text) as unknown,
        () => undefined,
      ),
  }
}
