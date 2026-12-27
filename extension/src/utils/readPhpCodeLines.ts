import { randomBytes } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname } from 'node:path'

import { z } from 'zod'

import { PHP_CHECK_TIMEOUT_MS, PHP_LINE_WINDOW } from '../constants'
import { DbgpConnection, type DbgpEvent } from '../dbgpConnection'
import type { OneBasedLine } from '../domainTypes'
import { listenOnLoopback } from '../ownDebugServer'
import type { PhpCompiler, ReadPhpCodeLines } from '../phpDebugTypes'
import { PHP_LINE_CHECK } from '../phpLineCheckPaths'

import { isSameSecret } from './isSameSecret'
import { runRustCommand } from './runRustCommand'

/** What stands before each line the script prints about a file. */
const REPORT_START = 'codebook-php-lines '
/** The most the script prints: one sentence of PHP for each of two files. */
const REPORT_LIMIT_BYTES = 256 * 1024
const fileReportSchema = z.object({
  isCompiled: z.boolean(),
  message: z.string().nullable(),
  line: z.number().int().nullable(),
})
type FileReport = z.infer<typeof fileReportSchema>

/** A line of a file, asked about by a breakpoint. */
type AskedLine = { path: string; line: OneBasedLine }

/** The lines around each asked one, so a refusal can name the nearest that hold code. */
function windowOf(lines: readonly number[]): number[] {
  const window = lines.flatMap((line) =>
    Array.from(
      { length: 2 * PHP_LINE_WINDOW + 1 },
      (_, index) => line - PHP_LINE_WINDOW + index,
    ),
  )
  return [...new Set(window)].filter((line) => line >= 1)
}

/**
 * The debugger the check's own PHP connects to: it puts a breakpoint on every asked line and keeps those PHP leaves where they are.
 * Used by {@link readPhpCodeLines} for one check.
 */
class LineListener {
  readonly token = randomBytes(16).toString('hex')
  /** The lines that hold code, by file. */
  readonly found: AskedLine[] = []
  private readonly server: Server
  private readonly sockets = new Set<Socket>()
  private readonly askedById = new Map<string, AskedLine>()

  constructor(private readonly asked: readonly AskedLine[]) {
    this.server = createServer((socket) => {
      this.sockets.add(socket)
      // PHP runs on without its debugger then, and the known line stays unanswered.
      this.ask(socket).catch(() => socket.destroy())
    })
  }

  listen(): Promise<number> {
    return listenOnLoopback(this.server)
  }

  close(): void {
    this.server.close()
    for (const socket of this.sockets) socket.destroy()
  }

  private async ask(socket: Socket): Promise<void> {
    const connection = new DbgpConnection(socket, (event) =>
      this.hear(connection, event),
    )
    const { token = '' } = await connection.init
    if (!isSameSecret(token, this.token))
      throw new Error('A connection of another program.')
    await connection.setFeatures()
    for (const asked of this.asked)
      this.askedById.set(
        await connection.setBreakpoint(asked.path, asked.line),
        asked,
      )
    await connection.resume('run')
  }

  private hear(connection: DbgpConnection, event: DbgpEvent): void {
    if (event.kind === 'closed') return
    if (event.kind !== 'resolved') {
      // PHP ran the check's own script to its end, and ends once it is told to go on.
      connection.resume('run').catch(() => connection.close())
      return
    }
    const asked = this.askedById.get(event.id)
    // PHP moves the breakpoint of a line without code to the next one that holds some.
    if (asked?.line === event.line) this.found.push(asked)
  }
}

/** The options that make PHP compile without any setting of the learner, and Xdebug tell the lines: it does only when it is loaded before OPcache. */
function optionsOf(compiler: PhpCompiler, port: number): string[] {
  const { xdebugFile, opcacheFile, readingSettings } = compiler
  const settings = [
    ['zend_extension', xdebugFile],
    ...(opcacheFile === undefined ? [] : [['zend_extension', opcacheFile]]),
    ...Object.entries(readingSettings),
    ['opcache.enable_cli', '1'],
    ['xdebug.mode', 'debug'],
    ['xdebug.start_with_request', 'yes'],
    ['xdebug.client_host', '127.0.0.1'],
    ['xdebug.client_port', String(port)],
    ['xdebug.log_level', '0'],
  ]
  return [
    '-n',
    ...settings.flatMap(([name, value]) => ['-d', `${name}=${value}`]),
  ]
}

/** Starts PHP on the known file and the asked one, and gives what it printed about each. @throws When it does not end by itself in time. */
async function compileFiles(
  compiler: PhpCompiler,
  realPath: string,
  listener: LineListener,
  signal: AbortSignal,
): Promise<FileReport[]> {
  const printed: string[] = []
  const { script, knownFile } = PHP_LINE_CHECK
  const { ending } = await runRustCommand({
    executable: compiler.php,
    arguments: [
      ...optionsOf(compiler, await listener.listen()),
      script,
      knownFile,
      realPath,
    ],
    cwd: dirname(script),
    environment: { ...compiler.environment, DBGP_COOKIE: listener.token },
    timeoutMs: PHP_CHECK_TIMEOUT_MS,
    signal,
    maxLineBytes: REPORT_LIMIT_BYTES,
    maxStdoutBytes: REPORT_LIMIT_BYTES,
    onStdoutLine: (line) => printed.push(line),
  })
  signal.throwIfAborted()
  if (ending !== 'exited')
    throw new Error('PHP did not end while it was asked which lines hold code.')
  return printed
    .filter((line) => line.startsWith(REPORT_START))
    .map((line) =>
      fileReportSchema.parse(JSON.parse(line.slice(REPORT_START.length))),
    )
}

/** PHP's sentence about a file it cannot compile, with the line it names. */
function syntaxErrorOf(message: string, line: OneBasedLine | null): string {
  return line === null || / on line \d+$/.test(message)
    ? message
    : `${message} on line ${line}`
}

/**
 * Asks PHP which lines of a file it can pause on, before the learner is asked and without running anything of the project.
 *
 * Why it exists: a breakpoint on a line without code would silently pause on another one or never. Only PHP knows which lines hold code, and it says so when it compiles a file. `php -n` reads no setting of the learner, so no preload and no `auto_prepend_file` of the project runs, and the file is compiled by `opcache_compile_file`, never included.
 * Called by {@link planPhpTestExecution} for each file with a stop.
 * @param compiler - The PHP, its Xdebug and OPcache, and the learner's settings that change how a file is read.
 * @param file - The file's real path and the asked lines.
 * @param signal - Ends the check; it then rejects with the signal's reason.
 * @returns
 * - `codeLines`: every line within {@link PHP_LINE_WINDOW} of an asked one that holds code, in order
 * - `syntaxError`: PHP's own sentence about a file it cannot compile
 * @throws When PHP does not start, does not end within {@link PHP_CHECK_TIMEOUT_MS}, cannot read the file, or does not tell the lines of Codebook's own known file: such a PHP is not taken for one that found no code.
 * @example await readPhpCodeLines(compiler, { realPath: '/shop/src/Cart.php', lines: [12] }, signal) // => { codeLines: [9, 12, 13] }
 */
export const readPhpCodeLines: ReadPhpCodeLines = async (
  compiler,
  { realPath, lines },
  signal,
) => {
  const { knownFile, knownCodeLine, knownEmptyLine } = PHP_LINE_CHECK
  const listener = new LineListener([
    { path: knownFile, line: knownEmptyLine },
    { path: knownFile, line: knownCodeLine },
    ...windowOf(lines).map((line) => ({ path: realPath, line })),
  ])
  try {
    const reports = await compileFiles(compiler, realPath, listener, signal)
    const linesIn = (path: string): number[] =>
      listener.found
        .filter((found) => found.path === path)
        .map(({ line }) => line)
        .toSorted((left, right) => left - right)
    if (linesIn(knownFile).join() !== String(knownCodeLine))
      throw new Error('PHP did not say which lines of a known file hold code.')
    const report = reports[1]
    if (report?.isCompiled) return { codeLines: linesIn(realPath) }
    if (!report?.message) throw new Error('PHP could not read the file.')
    return { syntaxError: syntaxErrorOf(report.message, report.line) }
  } finally {
    listener.close()
  }
}
