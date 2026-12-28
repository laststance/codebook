import type { Socket } from 'node:net'

import { DBGP_MESSAGE_LIMIT_BYTES } from './constants'
import type { OneBasedLine } from './domainTypes'
import type { PhpEvaluator } from './phpDebugTypes'
import { dbgpUriOf, pathOfDbgpUri } from './utils/dbgpFileUri'
import { type DbgpElement, readDbgpMessage } from './utils/readDbgpMessage'

/** What a PHP process says of itself when it connects. */
export type DbgpInit = {
  processId: number
  /** What the process got as `DBGP_COOKIE`; absent for one that got none. */
  token: string | undefined
  phpVersion: string
  xdebugVersion: string
}

/** A place in the program; without a path in code that no file holds, as in an `eval`. */
export type DbgpPlace = { path: string | undefined; line: OneBasedLine }

/** One frame of a paused process as Xdebug names it, the paused one first. */
export type DbgpFrame = {
  level: number
  /** `Shop\Cart->total`, `include`, `{main}`. */
  where: string
  path?: string
  line: OneBasedLine
}

/** What a connection tells by itself, in the order it came. */
export type DbgpEvent =
  | { kind: 'break'; at: DbgpPlace }
  /** The last statement ran; PHP ends with its own exit code once it is told to `run` again. */
  | { kind: 'stopping' }
  /** PHP loaded the file of a breakpoint and names the line it stands on. */
  | { kind: 'resolved'; id: string; line: OneBasedLine }
  | { kind: 'closed'; sawStopping: boolean }

export type DbgpResume = 'run' | 'step_into' | 'step_over' | 'step_out'

/**
 * Xdebug answered a command with an error of its own; the message is its sentence. PHP stands where it stood and takes the next command.
 *
 * Why it exists: a breakpoint Xdebug does not take is no end of the connection, which every other error of a command is.
 * Thrown by {@link DbgpConnection} and told apart by {@link PhpBreakpoints}.
 */
export class DbgpRefusal extends Error {}

/** Whoever waits for a message. */
type Waiting = {
  resolve(answer: DbgpElement): void
  reject(reason: Error): void
}
/** A command whose answer has not come. */
type OpenCommand = Waiting & { command: string; args: string }

/** Without these two PHP does not say on which line a breakpoint stands. */
const NEEDED_FEATURES = ['notify_ok', 'resolved_breakpoints'] as const
/** Whole texts, and nothing below a value: only the text of Codebook's reader is ever asked for. */
const READING_FEATURES = {
  max_data: '0',
  max_depth: '0',
  max_children: '1',
} as const
/** The most digits the length of a message within {@link DBGP_MESSAGE_LIMIT_BYTES} has. */
const LENGTH_MAX_DIGITS = String(DBGP_MESSAGE_LIMIT_BYTES).length
const NUL = 0

/** The first child element of a name. */
function childOf(element: DbgpElement, name: string): DbgpElement | undefined {
  return element.children.find((child) => child.name === name)
}

/** An attribute that has to be a whole number from `least` on. @throws When it is none. */
function numberOf(element: DbgpElement, name: string, least: number): number {
  const number = Number(element.attributes[name] || Number.NaN)
  if (!Number.isSafeInteger(number) || number < least)
    throw new Error(`Xdebug sent "${element.name}" without a ${name}.`)
  return number
}

/** The file and line an element of a message names. */
function placeOf(element: DbgpElement): DbgpPlace {
  return {
    path: pathOfDbgpUri(element.attributes.filename ?? ''),
    line: numberOf(element, 'lineno', 0),
  }
}

function initOf(message: DbgpElement): DbgpInit {
  if (message.name !== 'init')
    throw new Error('The connection did not begin as Xdebug does.')
  const { session, 'xdebug:language_version': phpVersion = '' } =
    message.attributes
  return {
    processId: numberOf(message, 'appid', 1),
    token: session,
    phpVersion,
    xdebugVersion: childOf(message, 'engine')?.attributes.version ?? '',
  }
}

/** Joins the pieces of a stream to the messages `<length> NUL <XML> NUL`. */
class DbgpFrames {
  private pieces: Buffer[] = []
  private size = 0
  /** How many bytes the message under way needs with both its NUL bytes; 0 until its length is known. */
  private needed = 0
  private lengthEnd = 0

  /** Takes a piece and gives every message that is whole now. @throws For what is no length, and for a message above the bound. */
  take(piece: Buffer): string[] {
    this.pieces.push(piece)
    this.size += piece.length
    const messages: string[] = []
    while (this.size >= Math.max(this.needed, 1)) {
      const bytes = Buffer.concat(this.pieces, this.size)
      const isUnderWay = this.needed > 0 || this.readLength(bytes)
      this.pieces = [bytes]
      if (!isUnderWay || this.size < this.needed) break
      messages.push(this.cut(bytes))
    }
    return messages
  }

  /** Whether the length of the next message is known now. */
  private readLength(bytes: Buffer): boolean {
    const end = bytes.indexOf(NUL)
    const digits = bytes.toString('latin1', 0, end === -1 ? undefined : end)
    const length = Number(digits)
    if (
      digits.length > LENGTH_MAX_DIGITS ||
      !/^\d*$/.test(digits) ||
      length > DBGP_MESSAGE_LIMIT_BYTES
    )
      throw new Error('Xdebug sent a message Codebook does not read.')
    if (end === -1) return false
    this.lengthEnd = end
    this.needed = end + length + 2
    return true
  }

  private cut(bytes: Buffer): string {
    const { needed, lengthEnd } = this
    if (bytes[needed - 1] !== NUL)
      throw new Error('A message of Xdebug is longer than it said.')
    this.needed = 0
    this.size -= needed
    this.pieces = [bytes.subarray(needed)]
    return bytes.toString('utf8', lengthEnd + 1, needed - 1)
  }
}

/**
 * One connection of a PHP process: Codebook's commands one after the other, their answers by number, and what PHP tells by itself.
 *
 * Why it exists: PHP takes no command while it runs, and Xdebug speaks between the answers; here a command that would wait in PHP's queue until the next break is refused, a break is an event however long PHP ran, and what was asked at a pause does not outlive it.
 * Made by {@link PhpSessionServer} for each connection of a run, and by {@link readPhpCodeLines}. What cannot be read ends the connection.
 *
 * @example
 * const connection = new DbgpConnection(socket, (event) => handle(event))
 * const { token } = await connection.init
 * await connection.setFeatures()
 * const id = await connection.setBreakpoint('/repo/src/Cart.php', 12)
 * await connection.resume('run') // then an event: { kind: 'break', at: { path: '/repo/src/Cart.php', line: 12 } }
 */
export class DbgpConnection implements Pick<PhpEvaluator, 'evaluate'> {
  /** Rejects when the connection closes before, or does not begin as Xdebug does. */
  readonly init: Promise<DbgpInit>
  private readonly frames = new DbgpFrames()
  /** The command PHP has, by its number, and those that wait until it is answered: Xdebug closes a connection on which more than 64 KB wait. */
  private asked?: OpenCommand & { number: number }
  private readonly queued: OpenCommand[] = []
  private readonly events: DbgpEvent[] = []
  /** The breakpoints an answer gave an id to. */
  private readonly namedIds = new Set<string>()
  /** The lines of breakpoints whose id no answer gave yet: for a loaded file Xdebug tells the line first. */
  private readonly earlyLines = new Map<string, number>()
  private lastNumber = 0
  /** The number of the command PHP runs on since; it answers it at the next break. */
  private running?: number
  private sawStopping = false
  private isHeld = false
  private settleInit?: Waiting

  constructor(
    private readonly socket: Socket,
    private readonly onEvent: (event: DbgpEvent) => void,
  ) {
    this.init = new Promise<DbgpElement>((resolve, reject) => {
      this.settleInit = { resolve, reject }
    }).then(initOf)
    // Whoever does not wait for it hears of the end by the event.
    this.init.catch(() => socket.destroy())
    socket.on('data', (piece) => this.receive(piece))
    socket.on('error', () => socket.destroy())
    socket.once('close', () => this.settleClosed())
  }

  /** Whether nothing comes from PHP any more. */
  get isClosed(): boolean {
    return this.socket.destroyed
  }

  /**
   * Switches on what Codebook needs of Xdebug.
   * @throws When Xdebug refuses one of the two features without which no line can be told.
   */
  async setFeatures(): Promise<void> {
    for (const name of NEEDED_FEATURES) {
      const answer = await this.ask('feature_set', `-n ${name} -v 1`)
      if (answer.attributes.success !== '1')
        throw new Error(`This Xdebug does not know the feature "${name}".`)
    }
    for (const [name, value] of Object.entries(READING_FEATURES))
      await this.ask('feature_set', `-n ${name} -v ${value}`)
  }

  /**
   * Sets a breakpoint on a line.
   * @returns Its id; a `resolved` event for it comes after this answer, never before.
   * @throws A {@link DbgpRefusal} for a line that has one already.
   */
  async setBreakpoint(path: string, line: OneBasedLine): Promise<string> {
    const answer = await this.ask(
      'breakpoint_set',
      `-t line -f ${dbgpUriOf(path)} -n ${line}`,
    )
    const { id } = answer.attributes
    if (!id) throw new Error('Xdebug gave a breakpoint no id.')
    this.namedIds.add(id)
    const earlyLine = this.earlyLines.get(id)
    if (earlyLine !== undefined)
      this.tell({ kind: 'resolved', id, line: earlyLine })
    this.earlyLines.delete(id)
    return id
  }

  async removeBreakpoint(id: string): Promise<void> {
    await this.ask('breakpoint_remove', `-d ${id}`)
  }

  /** The stack of the paused process; empty before its first statement. */
  async stack(): Promise<DbgpFrame[]> {
    const answer = await this.ask('stack_get')
    return answer.children.map((frame) => {
      const { path, line } = placeOf(frame)
      return {
        level: numberOf(frame, 'level', 0),
        where: frame.attributes.where ?? '',
        ...(path === undefined ? {} : { path }),
        line,
      }
    })
  }

  async evaluate(expression: string): Promise<string> {
    const code = Buffer.from(expression).toString('base64')
    const property = childOf(await this.ask('eval', `-- ${code}`), 'property')
    const { type, encoding } = property?.attributes ?? {}
    if (!property || type !== 'string' || encoding !== 'base64')
      throw new Error('PHP answered with something else than a text.')
    return Buffer.from(property.text, 'base64').toString('utf8')
  }

  /**
   * Lets PHP go on.
   * @returns Once the command is written. The next break or the end is an event, however long PHP runs. What is still asked at this pause rejects at once.
   */
  async resume(how: DbgpResume): Promise<void> {
    this.refuseUnlessPaused()
    this.rejectOpen('PHP went on before it answered.')
    await new Promise<void>((resolve, reject) => {
      this.running = this.write(how, '', (error) =>
        error ? reject(error) : resolve(),
      )
    })
  }

  /**
   * Takes the debugger away from PHP: it runs on to the end of its program, and Xdebug does not connect for that program again, as it does once behind a connection that only closed.
   * @returns Once PHP took it.
   * @throws When the connection closed before.
   */
  async detach(): Promise<void> {
    await this.ask('detach')
    // Xdebug closes the connection as well; whoever hears of that need not wait for it.
    this.close()
  }

  /** Closes the connection; PHP then runs on without a debugger. Every open command rejects. */
  close(): void {
    this.socket.destroy()
  }

  /** Leaves PHP where it stands, for a run that is over while its processes are not: the connection stays open until PHP ends, every open command rejects, and none is taken any more. */
  hold(): void {
    this.isHeld = true
    this.rejectOpen('The run is over.')
  }

  private refuseUnlessPaused(): void {
    if (this.isClosed) throw new Error('The connection to PHP is closed.')
    if (this.isHeld) throw new Error('The run is over.')
    if (this.running !== undefined) throw new Error('PHP is not paused.')
  }

  private async ask(command: string, args = ''): Promise<DbgpElement> {
    this.refuseUnlessPaused()
    const answer = await new Promise<DbgpElement>((resolve, reject) => {
      this.queued.push({ command, args, resolve, reject })
      this.askNext()
    })
    const error = childOf(answer, 'error')
    if (error)
      throw new DbgpRefusal(
        childOf(error, 'message')?.text ||
          `Xdebug refused "${command}" (${error.attributes.code}).`,
      )
    return answer
  }

  /** Hands PHP the next command, once it answered the one before. */
  private askNext(): void {
    if (this.asked) return
    const next = this.queued.shift()
    if (next)
      this.asked = { ...next, number: this.write(next.command, next.args) }
  }

  /** Writes one command, with one space between its parts: PHP takes two for a mistake. @returns Its number. */
  private write(
    command: string,
    args: string,
    onWritten?: (error?: Error | null) => void,
  ): number {
    const number = (this.lastNumber += 1)
    const text = `${command} -i ${number}${args && ` ${args}`}\0`
    this.socket.write(text, onWritten)
    return number
  }

  private receive(piece: Buffer): void {
    if (this.isClosed) return
    try {
      for (const xml of this.frames.take(piece)) this.read(readDbgpMessage(xml))
    } catch (error) {
      // What came after this cannot be told apart any more.
      const reason = error instanceof Error ? error : new Error(String(error))
      this.settleInit?.reject(reason)
      this.socket.destroy()
    }
  }

  private read(message: DbgpElement): void {
    if (this.settleInit) {
      this.settleInit.resolve(message)
      this.settleInit = undefined
    } else if (message.name === 'notify') this.readNotification(message)
    else if (message.name === 'response') this.readAnswer(message)
  }

  private readNotification(message: DbgpElement): void {
    if (message.attributes.name !== 'breakpoint_resolved') return
    const breakpoint = childOf(message, 'breakpoint')
    const id = breakpoint?.attributes.id
    if (!breakpoint || !id) return
    const line = numberOf(breakpoint, 'lineno', 1)
    if (this.namedIds.has(id)) this.tell({ kind: 'resolved', id, line })
    else this.earlyLines.set(id, line)
  }

  private readAnswer(message: DbgpElement): void {
    const number = numberOf(message, 'transaction_id', 1)
    if (number === this.running) this.readPause(message)
    // Nobody waits any more for what was asked before PHP went on.
    if (number !== this.asked?.number) return
    this.asked.resolve(message)
    this.asked = undefined
    this.askNext()
  }

  /** The answer to a command PHP ran on since: it stands somewhere, or it is about to end. */
  private readPause(message: DbgpElement): void {
    const { status } = message.attributes
    if (status === 'break') {
      const at = childOf(message, 'xdebug:message')
      this.running = undefined
      this.tell({
        kind: 'break',
        at: at ? placeOf(at) : { path: undefined, line: 0 },
      })
    } else if (status === 'stopping') {
      this.running = undefined
      this.sawStopping = true
      this.tell({ kind: 'stopping' })
    } else if (status !== 'stopped')
      throw new Error('PHP neither paused nor ended.')
  }

  private settleClosed(): void {
    this.settleInit?.reject(new Error('The connection closed at once.'))
    this.rejectOpen('The connection to PHP closed.')
    this.tell({ kind: 'closed', sawStopping: this.sawStopping })
  }

  private rejectOpen(reason: string): void {
    for (const { reject } of [this.asked, ...this.queued].flatMap(
      (command) => command ?? [],
    ))
      reject(new Error(reason))
    this.asked = undefined
    this.queued.length = 0
  }

  /** Tells events in their order, after everyone who waits for an answer that came before them has it. */
  private tell(event: DbgpEvent): void {
    this.events.push(event)
    if (this.events.length === 1)
      setImmediate(() => {
        for (const told of this.events.splice(0)) this.onEvent(told)
      })
  }
}
