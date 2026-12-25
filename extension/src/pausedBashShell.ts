import type { Socket } from 'node:net'

import { BASH_DEBUG_CONNECTION_LIMIT_BYTES } from './constants'

/** One frame of a paused script, innermost first, as Bash names it. */
type BashReportedFrame = { name: string; source: string; line: number }

/** How the learner goes on from a pause: into the next command that runs, over the functions it calls, or out of the running function or file. */
export type BashStepKind = 'into' | 'over' | 'out'

/** What a shell tells when it reaches a line Codebook asked for, or a command at which a step may end. */
export type BashStopReport = {
  /** The numbers {@link BashSourceReads} gave to the files this shell, and the shells it came from, have read. */
  fileReports: number[]
  /** The number of the step that may end at this command; 0 for none. */
  step: number
  /** Whether that step was asked for in another shell, which started this one meanwhile: a subshell, a part of a pipeline, a background job. */
  isStartedMeanwhile: boolean
  /** `BASH_SUBSHELL`: how many subshells deep Bash says it runs. Bash 3.2 does not count the shell of a `<( … )`. */
  subshell: number
  /** Whether it is the script's own shell, which ends the script when it exits, not one the script started. */
  isScriptShell: boolean
  /** `$?` before the line. */
  status: string
  /** `LINENO`; 0 when the script unset it. */
  line: number
  /** The command about to run, as Bash prints it. */
  command: string
  /** `PIPESTATUS` before the line. */
  pipeStatus: string[]
  /** How many arguments the function, or the script, was called with; {@link BashStopReport.args} holds the first 256. */
  argCount: number
  args: string[]
  frames: BashReportedFrame[]
  /** `$0`: the name the script was started under. */
  scriptName: string
  /** `PWD`; `undefined` when the script unset it. */
  folder: string | undefined
  /** The script's trap handlers, as it wrote them. */
  trapHandlers: string[]
  /** The one of them that runs at the script's end; also while it runs. */
  exitHandler: string | undefined
  /** Whether a trap handler for a signal or an error can have run by now, or runs. Bash may not name its commands, so nobody saw what it read. */
  mayRunHandlers: boolean
  /** Whether the script has run an `eval`, or a command that can have been one: Bash numbers its code by lines of the file. */
  hasEvaluated: boolean
}

/** What a shell tells right after a command that may have read a file with `source`. */
export type BashFileReport = {
  /** The numbers of the shell's earlier reports, and of the shells it came from. */
  fileReports: number[]
  /** The file's name when Bash stands inside it; else empty: no file was read, or one without a command of its own. */
  entered: string
  /** The shell's folder, which a relative name starts from; empty when that folder was removed. */
  folder: string
  /** Every function of the shell as `name line file`; empty when {@link BashFileReport.entered} says the name. */
  functions: string
}

/** One text of a variable: its first 4,097 characters and its full length. */
export type BashText = { text: string; length: number }

/** A variable's value as the shell gives it; `refused` for a name that is none. */
type BashValue =
  /** A name reference (`local -n`) is the text it refers to; Codebook never follows it, which would run what stands in its brackets. */
  | ({ kind: 'text' | 'reference' } & BashText)
  | {
      kind: 'array'
      total: number
      /** The first 256 elements with their indexes or keys. */
      elements: Array<{ index: string } & BashText>
    }
  | { kind: 'unset' | 'refused' }

/** The names a paused shell holds. */
type BashNames = {
  all: string[]
  exported: ReadonlySet<string>
  arrays: ReadonlySet<string>
}

/** The shell closed its connection, or sent more than the bound. */
const SHELL_GONE = 'The paused shell went away.'

/**
 * Reads the fields of one connection, each ended by NUL.
 * Created by {@link BashDebugServer} for every connection, before it knows who is there, so its buffer is bounded.
 * @example const kind = await new BashFieldReader(socket).next() // => 'stop'
 */
export class BashFieldReader {
  private buffer: Buffer = Buffer.alloc(0)
  private isClosed = false
  private readonly waiting: Array<{
    resolve(field: string): void
    reject(error: Error): void
  }> = []

  constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => this.receive(chunk))
    socket.on('error', () => this.finish())
    socket.on('close', () => this.finish())
  }

  next(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject })
      this.deliver()
    })
  }

  /** Reads a whole number from 0; anything else ends the connection's use. */
  async count(): Promise<number> {
    const field = await this.next()
    if (!/^\d{1,9}$/.test(field))
      throw new Error('The shell sent a count that is no number.')
    return Number(field)
  }

  async list(length: number): Promise<string[]> {
    const fields: string[] = []
    while (fields.length < length) fields.push(await this.next())
    return fields
  }

  private receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    this.deliver()
    if (this.buffer.length > BASH_DEBUG_CONNECTION_LIMIT_BYTES)
      this.socket.destroy()
  }

  private finish(): void {
    this.isClosed = true
    this.deliver()
  }

  private deliver(): void {
    while (this.waiting.length > 0) {
      const end = this.buffer.indexOf(0)
      if (end === -1) break
      const field = this.buffer.subarray(0, end).toString('utf8')
      this.buffer = this.buffer.subarray(end + 1)
      this.waiting.shift()?.resolve(field)
    }
    if (!this.isClosed) return
    for (const { reject } of this.waiting.splice(0))
      reject(new Error(SHELL_GONE))
  }
}

/** The list a shell keeps of the file reports it knows. */
async function reportNumbers(fields: BashFieldReader): Promise<number[]> {
  return (await fields.next()).split(' ').filter(Boolean).map(Number)
}

/** One row of `trap -p`: the handler in single quotes, then its signal. */
const TRAP_ROW = /^trap -- '((?:[^']|'\\'')*)' (\S+)$/gm

/** The handlers `trap -p` lists, without the debugger's own. */
function trapHandlersOf(list: string): string[] {
  return [...list.matchAll(TRAP_ROW)].flatMap(([, handler = '', signal]) =>
    signal === 'DEBUG' ? [] : [handler],
  )
}

/** The handler for `EXIT` in the list `trap -p` prints. */
function exitHandlerOf(list: string): string | undefined {
  const row = [...list.matchAll(TRAP_ROW)].find(
    ([, , signal]) => signal === 'EXIT',
  )
  return row?.[1]?.replaceAll(String.raw`'\''`, "'")
}

/** `trap 'one handler' EXIT`; with another signal before it, the handler may run at any time. */
const EXIT_TRAP =
  /^trap (?:-- )?(?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|[\w.:-]+) (?:EXIT|0)$/

/**
 * Says whether a handler for a signal or an error can have run. One for `EXIT` alone runs when everything else is over, so it does not count.
 * @param noted - The `trap` commands the shell saw, one per row; `any` for one that is not for `EXIT` alone.
 * @param list - What `trap -p` prints now.
 */
function runsHandlers(noted: string, list: string): boolean {
  const signals = [...list.matchAll(TRAP_ROW)].flatMap(([, handler, signal]) =>
    handler === '' ? [] : signal,
  )
  return (
    signals.some((signal) => signal !== 'EXIT' && signal !== 'DEBUG') ||
    noted
      .split(/\n(?=trap |any$)/)
      .filter(Boolean)
      .some((command) => !EXIT_TRAP.test(command.trim()))
  )
}

/**
 * Reads the report a shell sends after its secret.
 * Called by {@link BashDebugServer} once the secret was compared.
 * @param fields - The connection's fields.
 * @returns The report.
 * @throws When the shell goes away or sends something else.
 * @example (await readBashStopReport(fields)).frames[0] // => { name: 'greet', source: 'hello.sh', line: 0 }
 */
export async function readBashStopReport(
  fields: BashFieldReader,
): Promise<BashStopReport> {
  const fileReports = await reportNumbers(fields)
  const handlers = await fields.next()
  const hasEvaluated = (await fields.next()) !== ''
  const step = await fields.count()
  const isStartedMeanwhile = (await fields.count()) === 1
  const subshell = await fields.count()
  const isScriptShell = (await fields.count()) === 1
  const status = await fields.next()
  const line = await fields.count()
  const command = await fields.next()
  const pipeStatus = await fields.list(await fields.count())
  const argCount = await fields.count()
  const args = await fields.list(await fields.count())
  const frames: BashReportedFrame[] = []
  const frameCount = await fields.count()
  while (frames.length < frameCount) {
    const name = await fields.next()
    const source = await fields.next()
    frames.push({ name, source, line: await fields.count() })
  }
  const scriptName = await fields.next()
  const hasFolder = (await fields.next()) !== ''
  const folder = await fields.next()
  const traps = await fields.next()
  return {
    fileReports,
    step,
    isStartedMeanwhile,
    subshell,
    isScriptShell,
    status,
    line,
    command,
    pipeStatus,
    argCount,
    args,
    frames,
    scriptName,
    folder: hasFolder ? folder : undefined,
    trapHandlers: trapHandlersOf(traps),
    exitHandler: exitHandlerOf(traps),
    mayRunHandlers: runsHandlers(handlers, traps),
    hasEvaluated,
  }
}

/**
 * Reads the report a shell sends after it may have read a file.
 * Called by {@link BashDebugServer} once the secret was compared.
 * @param fields - The connection's fields.
 * @returns The report.
 * @throws When the shell goes away.
 * @example (await readBashFileReport(fields)).entered // => './lib.sh'
 */
export async function readBashFileReport(
  fields: BashFieldReader,
): Promise<BashFileReport> {
  const fileReports = await reportNumbers(fields)
  const entered = await fields.next()
  // `pwd -P` ends its line; a folder's own name may hold a line end.
  const folder = (await fields.next()).replace(/\n$/, '')
  return { fileReports, entered, folder, functions: await fields.next() }
}

/** The non-empty lines of a list of names, the debugger's own left out. */
function namesOf(list: string): string[] {
  return list
    .split('\n')
    .filter((name) => name !== '' && !name.startsWith('__codebook_'))
}

/**
 * A shell that waits at a line: what it reported, and the questions it answers until it goes on.
 * Every line to the shell ends with `/`, because Bash takes characters of the script's `IFS` off a line's end.
 * Questions run one after another, whoever asks: the editor's Variables view and the run read the same shell.
 * Created by {@link BashDebugServer} for each pause.
 * @example await shell.read('count') // => { kind: 'text', text: '3', length: 1 }
 */
export class PausedBashShell {
  private lastQuestion: Promise<unknown> = Promise.resolve()
  private knownNames?: Promise<BashNames>
  private knownLocals?: Promise<string[]>

  constructor(
    private readonly socket: Socket,
    private readonly fields: BashFieldReader,
    readonly report: BashStopReport,
  ) {}

  names(): Promise<BashNames> {
    this.knownNames ??= this.ask('names', async () => ({
      all: namesOf(await this.fields.next()),
      exported: new Set(namesOf(await this.fields.next())),
      arrays: new Set(namesOf(await this.fields.next())),
    }))
    return this.knownNames
  }

  /** The names of the running function's own variables; none outside a function. Their values stay in the shell. */
  locals(): Promise<string[]> {
    this.knownLocals ??= this.ask('locals', async () =>
      namesOf(await this.fields.next()),
    )
    return this.knownLocals
  }

  /**
   * Reads one element of an array, however far behind the first 256 it stands.
   * @param name - The array.
   * @param key - Its index or key, without a control character. The shell compares it with the array's own and evaluates nothing.
   * @returns The element; `unset` when the array holds no such key.
   */
  element(name: string, key: string): Promise<BashValue> {
    return this.ask(`element ${key} ${name}`, () => this.readValue())
  }

  /** Reads one variable; the caller has already decided that its name is not a secret's. */
  async read(name: string): Promise<BashValue> {
    const isArray = (await this.names()).arrays.has(name)
    return this.ask(`get ${name} ${isArray ? 'a' : 's'}`, () =>
      this.readValue(),
    )
  }

  private async readValue(): Promise<BashValue> {
    const kind = await this.fields.next()
    const total = await this.fields.count()
    const sent = await this.fields.count()
    const elements: Array<{ index: string } & BashText> = []
    while (elements.length < sent) {
      const index = await this.fields.next()
      const length = await this.fields.count()
      elements.push({ index, length, text: await this.fields.next() })
    }
    if (kind === 'array') return { kind, total, elements }
    const [only] = elements
    if ((kind === 'text' || kind === 'reference') && only)
      return { kind, text: only.text, length: only.length }
    return { kind: kind === 'unset' ? 'unset' : 'refused' }
  }

  private ask<Answer>(
    question: string,
    readAnswer: () => Promise<Answer>,
  ): Promise<Answer> {
    const answer = this.lastQuestion.then(() => {
      this.socket.write(`${question}/\n`)
      return readAnswer()
    })
    this.lastQuestion = answer.catch(() => undefined)
    return answer
  }

  /** Lets the script go on with these lines armed, once every question asked before is answered. */
  goOn(lines: string): Promise<void> {
    return this.answer(`go ${lines}`)
  }

  /** The same, until the step of this number can end. */
  stepOn(kind: BashStepKind, number: number, lines: string): Promise<void> {
    return this.answer(`step ${kind} ${number} ${lines}`)
  }

  /** Lets a step go on that cannot end at this command. */
  keepStepping(lines: string): Promise<void> {
    return this.answer(`again ${lines}`)
  }

  private async answer(text: string): Promise<void> {
    await this.lastQuestion
    this.socket.end(`${text}/\n`)
  }

  /** Ends the shell with exit code 143, as a `SIGTERM` would; its `EXIT` trap runs. */
  end(): void {
    this.socket.end('end/\n')
  }
}
