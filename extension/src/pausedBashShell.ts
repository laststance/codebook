import type { Socket } from 'node:net'

import {
  BASH_DEBUG_CONNECTION_LIMIT_BYTES,
  BASH_FUNCTION_NAME_MAX_CHARS,
} from './constants'
import type { OneBasedLine } from './domainTypes'
import { isSecretName } from './utils/isSecretName'
import { readBashLocals } from './utils/readBashLocals'

/** One frame of a paused script, innermost first, as Bash names it; without a name when the script unset `FUNCNAME`. */
type BashReportedFrame = {
  name: string | undefined
  source: string
  line: OneBasedLine
}

/** How the learner goes on from a pause: into the next command that runs, over the functions it calls, or out of the running function or file. */
export type BashStepKind = 'into' | 'over' | 'out'

/** What a shell tells when it reaches a line Codebook asked for, or a command at which a step may end. */
export type BashStopReport = {
  /** The first number of the version of Bash. */
  major: number
  /** The numbers {@link BashSourceReads} gave to the files this shell, and the shells it came from, have read. */
  fileReports: number[]
  /** The number of the step that may end at this command; 0 for none. */
  step: number
  /** Whether that step was asked for in another shell, which started this one meanwhile: a subshell, a part of a pipeline, a background job; `undefined` when Bash 3.2 does not tell. */
  isStartedMeanwhile: boolean | undefined
  /** Whether it is the script's own shell, not one the script started; `undefined` when Bash 3.2 does not tell. */
  isScriptShell: boolean | undefined
  /** Whether the command before was the same, on the same line and as deep. */
  isRepeated: boolean
  /** `BASH_SUBSHELL`, whatever the script keeps in it; empty when it is unset. Bash 3.2 does not count the shell of a `<( … )`. */
  subshell: string
  /** `$?` before the line. */
  status: string
  /** `LINENO`; 0 when the script unset it, whatever it keeps in it now. */
  line: OneBasedLine
  /** The command about to run, as Bash prints it; empty, which is no line's command, for one above the bound. */
  command: string
  /** `PIPESTATUS` before the line. */
  pipeStatus: string[]
  /** How many arguments the function, or the script, was called with; {@link BashStopReport.args} holds the first 256. */
  argCount: number
  args: BashText[]
  frames: BashReportedFrame[]
  /** `$0`: the name the script was started under. */
  scriptName: string
  /** `PWD`; `undefined` when it is unset or empty. */
  folder: string | undefined
  /** The script's trap handlers, as it wrote them. */
  trapHandlers: string[]
  /** The one of them that runs at the script's end; also while it runs. */
  exitHandler: string | undefined
  /** Whether the script has set any trap. */
  hasTraps: boolean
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
  /** The shell's folder, which a relative name starts from; empty when `PWD` does not lead there. */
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

/** How a shell is let go once the end was asked for: it has no line to stop on any more. */
export const LET_GO = 'go |/\n'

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
  /** Whether the field that is read has passed the bound; `undefined` while none may. */
  private isTooLong?: boolean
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

  /** Reads a field that may be longer than the bound; `undefined` for one that is. Its text is read over, because a closed connection would end the script in the middle of it. */
  async nextWithinBound(): Promise<string | undefined> {
    this.isTooLong = false
    const field = await this.next()
    const { isTooLong } = this
    this.isTooLong = undefined
    return isTooLong ? undefined : field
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
    if (this.buffer.length <= BASH_DEBUG_CONNECTION_LIMIT_BYTES) return
    if (this.isTooLong === undefined) {
      this.socket.destroy()
      return
    }
    this.isTooLong = true
    this.buffer = Buffer.alloc(0)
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

/** Reads texts of which the shell sent the length and the beginning. */
async function readTexts(
  fields: BashFieldReader,
  count: number,
): Promise<BashText[]> {
  const texts: BashText[] = []
  while (texts.length < count) {
    const length = await fields.count()
    texts.push({ length, text: await fields.next() })
  }
  return texts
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

/** Yes, no, or `?` for what Bash 3.2 does not tell. */
async function readAnswer(
  fields: BashFieldReader,
): Promise<boolean | undefined> {
  const answer = await fields.next()
  return answer === '?' ? undefined : answer === '1'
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
  const major = await fields.count()
  const fileReports = await reportNumbers(fields)
  const handlers = await fields.next()
  const hasEvaluated = (await fields.next()) !== ''
  const step = await fields.count()
  const isStartedMeanwhile = await readAnswer(fields)
  const isScriptShell = await readAnswer(fields)
  const isRepeated = (await fields.count()) === 1
  const subshell = await fields.next()
  const status = await fields.next()
  const line = await fields.count()
  const command = (await fields.nextWithinBound()) ?? ''
  const pipeStatus = await fields.list(await fields.count())
  const argCount = await fields.count()
  const args = await readTexts(fields, await fields.count())
  const frames: BashReportedFrame[] = []
  const frameCount = await fields.count()
  while (frames.length < frameCount) {
    const name = await fields.next()
    const source = await fields.next()
    const line = await fields.count()
    frames.push({ name: name || undefined, source, line })
  }
  const scriptName = await fields.next()
  const folder = await fields.next()
  const traps = await fields.next()
  return {
    major,
    fileReports,
    step,
    isStartedMeanwhile,
    isScriptShell,
    isRepeated,
    subshell,
    status,
    line,
    command,
    pipeStatus,
    argCount,
    args,
    frames,
    scriptName,
    folder: folder || undefined,
    trapHandlers: trapHandlersOf(traps),
    exitHandler: exitHandlerOf(traps),
    hasTraps: handlers !== '' || trapHandlersOf(traps).length > 0,
    mayRunHandlers: runsHandlers(handlers, traps),
    hasEvaluated,
  }
}

/**
 * Reads the report a shell sends after it may have read a file.
 * Called by {@link BashDebugServer} once the secret was compared.
 * @param fields - The connection's fields.
 * @param ask - Sends the shell a line; it is asked where its functions stand when no file has a command of its own.
 * @returns The report.
 * @throws When the shell goes away.
 * @example (await readBashFileReport(fields, ask)).entered // => './lib.sh'
 */
export async function readBashFileReport(
  fields: BashFieldReader,
  ask: (line: string) => void,
): Promise<BashFileReport> {
  const fileReports = await reportNumbers(fields)
  const entered = await fields.next()
  const folder = await fields.next()
  const names = namesOf(await fields.next()).filter(
    (name) => name.length < BASH_FUNCTION_NAME_MAX_CHARS,
  )
  if (names.length > 0) ask(`places ${names.join(' ')} `)
  const functions = names.length > 0 ? await fields.next() : ''
  return { fileReports, entered, folder, functions }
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
  private knownLocals?: Promise<string[] | undefined>
  /** Whether the script is being ended: nothing is asked any more, and no request lets the shell go on. */
  private isEnding = false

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

  /**
   * The names of the running function's own variables. Bash prints them only with their values, so the shell empties every variable with a secret name for that moment.
   * @returns `undefined` when one of those cannot be emptied, or when the list is too long or cannot be read; none outside a function.
   */
  locals(): Promise<string[] | undefined> {
    this.knownLocals ??= this.askLocals()
    return this.knownLocals
  }

  private async askLocals(): Promise<string[] | undefined> {
    const { all, arrays } = await this.names()
    const secrets = all.filter(
      (name) => isSecretName(name) && !/^(?:OLD)?PWD$/.test(name),
    )
    if (secrets.some((name) => arrays.has(name))) return undefined
    const [list, isMasked] = await this.ask(
      ['locals', ...secrets].join(' '),
      async () => [
        await this.fields.nextWithinBound(),
        await this.fields.next(),
      ],
    )
    return isMasked === '1' && list !== undefined
      ? readBashLocals(list, new Set(all))
      : undefined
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
      if (this.isEnding) throw new Error(SHELL_GONE)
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

  /**
   * Has the shell leave this connection and wait on another one, where everything is as the script left it: in the middle of an answer a handler would print to Codebook, and could find a secret emptied.
   * Only the open question is still answered. Called by {@link BashDebugServer} before it signals the script.
   * @returns Settles when the connection is closed: Bash closes it last, and so does a shell that died.
   */
  async leave(): Promise<void> {
    this.isEnding = true
    await this.lastQuestion
    if (this.socket.writable) this.socket.write('leave/\n')
    // The shell sends nothing more here.
    await this.fields.next().catch(() => undefined)
  }

  /** Lets a shell go that did not leave in time; one that left is let go where it waits. */
  release(): void {
    if (this.socket.writable) this.socket.end(LET_GO)
  }

  /** Lets a step go on that cannot end at this command. */
  keepStepping(lines: string): Promise<void> {
    return this.answer(`again ${lines}`)
  }

  private async answer(text: string): Promise<void> {
    await this.lastQuestion
    if (!this.isEnding) this.socket.end(`${text}/\n`)
  }
}
