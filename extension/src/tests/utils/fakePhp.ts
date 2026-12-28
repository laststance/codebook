import { createConnection, type Socket } from 'node:net'

import { dbgpUriOf } from '../../utils/dbgpFileUri'

import { defer } from './defer'

/** One command Codebook sent, as PHP reads it: split at each space, so two of them give an empty part. */
export type SeenCommand = {
  name: string
  number: string
  args: string[]
  /** What stands behind `--`. */
  data: string
}

/** A frame a fake stack holds, the paused one first. */
export type FakePhpFrame = { where: string; path: string; line: number }

/** How a fake process says who it is. */
type FakePhpIdentity = {
  processId: number
  session?: string
  /** The stack it connects with: empty for a started process, the middle of its stack for a fork. */
  stack?: FakePhpFrame[]
  refusedFeature?: string
  /** What it serves, for a worker of a web server. */
  request?: FakePhpRequest
}

/** What a fake worker answers to Codebook's opening question. */
export type FakePhpRequest = {
  stamp?: string
  sapi?: string
  /** Each with its name. */
  cookies?: Record<string, string>
  /** By PHP's names for them: `HTTP_X_API_KEY`. */
  headers?: Record<string, string>
  /** The members of a form. */
  members?: Record<string, string>
}

const attribute = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

/** A message as Xdebug frames it. */
export function dbgpMessage(xml: string): Buffer {
  return Buffer.concat([
    Buffer.from(`${Buffer.byteLength(xml)}\0`),
    Buffer.from(xml),
    Buffer.from('\0'),
  ])
}

/**
 * A PHP process as its Xdebug speaks DBGp, driven by a test: it answers questions by itself and runs until the test says where it stands.
 * Connected by the tests of {@link DbgpConnection}, {@link PhpDebugServer} and {@link PhpRequestDebugServer}.
 * @example
 * const php = await FakePhp.connect(port, { processId: server.pid, session: 'the-token' })
 * await php.runs() // Codebook told it to go on
 * php.breakAt('/shop/src/Cart.php', 12)
 */
export class FakePhp {
  readonly commands: SeenCommand[] = []
  /** What the reader is told of the running test; `undefined` outside of one. */
  test: { testClass: string; testName: string } | undefined
  /** Why the reader cannot say which test runs. */
  readerError: string | undefined
  /** What Laravel's session keeps, as the reader is told. */
  keptSecrets: string[] = []
  /** Files that are loaded, each with where a breakpoint of a line comes to stand. */
  readonly loaded = new Map<string, (line: number) => number>()
  /** Whether `eval` is answered. */
  answersReader = true
  /** How it answers a breakpoint on a line otherwise than with an id: Xdebug's own error, or an answer that cannot be read. */
  readonly oddLines = new Map<number, 'refused' | 'without an id'>()
  isClosed = false
  /** Whether it was asked which calls stand. */
  isAskedForCalls = false
  private callsHeld: Promise<void> = Promise.resolve()
  private stack: FakePhpFrame[]
  private readonly breakpoints = new Map<
    string,
    { path: string; line: number }
  >()
  private rest = Buffer.alloc(0)
  /** The number of the command it runs on since. */
  private running?: { number: string; how: string }

  private constructor(
    readonly socket: Socket,
    private readonly identity: FakePhpIdentity,
  ) {
    this.stack = identity.stack ?? []
    socket.on('data', (piece) => this.receive(piece))
    socket.on('error', () => undefined)
    socket.on('close', () => (this.isClosed = true))
  }

  /** Holds the answer to the question which calls stand. @returns What gives it. @example const answer = php.holdCalls() */
  holdCalls(): () => void {
    const { promise, resolve } = defer<void>()
    this.callsHeld = promise
    return resolve
  }

  /** Connects and says who it is. */
  static async connect(
    port: number,
    identity: FakePhpIdentity,
  ): Promise<FakePhp> {
    const socket = createConnection({ port, host: '127.0.0.1' })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    const php = new FakePhp(socket, identity)
    const { processId, session } = identity
    php.say(
      `<?xml version="1.0" encoding="iso-8859-1"?>\n<init xmlns="urn:debugger_protocol_v1" fileuri="file:///shop/vendor/bin/phpunit" language="PHP" xdebug:language_version="8.4.1" protocol_version="1.0" appid="${processId}"${session === undefined ? '' : ` session="${session}"`}><engine version="3.5.3"><![CDATA[Xdebug]]></engine></init>`,
    )
    return php
  }

  /** The breakpoints it has now, as `Cart.php:12`. */
  get breakpointPlaces(): string[] {
    return [...this.breakpoints.values()].map(
      ({ path, line }) => `${path.split('/').at(-1)}:${line}`,
    )
  }

  /** How it was told to go on, `undefined` while it is paused. */
  get runsBy(): string | undefined {
    return this.running?.how
  }

  /** Loads a file: every breakpoint in it comes to stand on a line. */
  load(
    path: string,
    standsOn: (line: number) => number = (line) => line,
  ): void {
    this.loaded.set(path, standsOn)
    for (const [id, breakpoint] of this.breakpoints)
      if (breakpoint.path === path) this.tellLine(id, breakpoint)
  }

  /** Comes to a line and waits there. */
  breakAt(path: string, line: number, callers: FakePhpFrame[] = []): void {
    this.stack = [{ where: 'Shop\\Cart->total', path, line }, ...callers]
    this.answerRunning(
      'break',
      `<xdebug:message filename="${attribute(dbgpUriOf(path))}" lineno="${line}"></xdebug:message>`,
    )
  }

  /** Ran its last statement and waits to be told to end. */
  stopping(): void {
    this.answerRunning('stopping', '')
  }

  /** Answers the last question, which it had left open. */
  answerLast(): void {
    const last = this.commands.at(-1)
    if (last) this.answer(last)
  }

  /** Dies: the connection closes without a word. */
  die(): void {
    this.socket.destroy()
  }

  /** Sends XML as it is. */
  say(xml: string): void {
    this.socket.write(dbgpMessage(xml))
  }

  private answerRunning(status: string, inside: string): void {
    const { running } = this
    if (!running) throw new Error('This PHP was not told to go on.')
    this.running = undefined
    this.say(
      `<response xmlns="urn:debugger_protocol_v1" command="${running.how}" transaction_id="${running.number}" status="${status}" reason="ok">${inside}</response>`,
    )
  }

  private receive(piece: Buffer): void {
    this.rest = Buffer.concat([this.rest, piece])
    for (
      let end = this.rest.indexOf(0);
      end !== -1;
      end = this.rest.indexOf(0)
    ) {
      const [name = '', flag, number = '', ...rest] = this.rest
        .toString('utf8', 0, end)
        .split(' ')
      if (flag !== '-i') throw new Error('A command without its number.')
      this.rest = this.rest.subarray(end + 1)
      const dataAt = rest.indexOf('--')
      const command: SeenCommand = {
        name,
        number,
        args: dataAt === -1 ? rest : rest.slice(0, dataAt),
        data:
          dataAt === -1
            ? ''
            : Buffer.from(rest[dataAt + 1] ?? '', 'base64').toString('utf8'),
      }
      this.commands.push(command)
      this.answer(command)
    }
  }

  private answer(command: SeenCommand): void {
    const { name, number, args } = command
    if (name === 'run' || name.startsWith('step_')) {
      this.running = { number, how: name }
      return
    }
    if (name === 'detach') {
      // Xdebug answers and closes the connection; PHP runs on.
      this.socket.end(
        dbgpMessage(
          `<response xmlns="urn:debugger_protocol_v1" command="detach" transaction_id="${number}" status="stopping" reason="ok"></response>`,
        ),
      )
      return
    }
    const reply = (attributes: string, inside = ''): void =>
      this.say(
        `<response xmlns="urn:debugger_protocol_v1" command="${name}" transaction_id="${number}" ${attributes}>${inside}</response>`,
      )
    if (name === 'feature_set')
      reply(`success="${args[1] === this.identity.refusedFeature ? 0 : 1}"`)
    else if (name === 'stack_get') {
      this.isAskedForCalls = true
      void this.callsHeld.then(() =>
        reply(
          '',
          this.stack
            .map(
              ({ where, path, line }, level) =>
                `<stack where="${attribute(where)}" level="${level}" type="file" filename="${attribute(dbgpUriOf(path))}" lineno="${line}"></stack>`,
            )
            .join(''),
        ),
      )
    } else if (name === 'breakpoint_set') this.setBreakpoint(args, reply)
    else if (name === 'breakpoint_remove') {
      this.breakpoints.delete(args[1] ?? '')
      reply('')
    } else if (this.answersReader) this.answerReader(reply, command.data)
  }

  private setBreakpoint(
    args: string[],
    reply: (attributes: string, inside?: string) => void,
  ): void {
    const id = `${this.identity.processId}${this.commands.length}`
    const uri = args[args.indexOf('-f') + 1] ?? ''
    const breakpoint = {
      path: decodeURIComponent(uri.slice('file://'.length)),
      line: Number(args[args.indexOf('-n') + 1]),
    }
    // Every Xdebug refuses a second breakpoint on one line of a file.
    const isTaken = [...this.breakpoints.values()].some(
      ({ path, line }) => path === breakpoint.path && line === breakpoint.line,
    )
    const oddity = isTaken ? 'refused' : this.oddLines.get(breakpoint.line)
    if (oddity) {
      reply(
        '',
        oddity === 'refused'
          ? '<error code="200"><message><![CDATA[breakpoint could not be set]]></message></error>'
          : '',
      )
      return
    }
    this.breakpoints.set(id, breakpoint)
    // For a loaded file Xdebug tells the line before it names the breakpoint.
    this.tellLine(id, breakpoint)
    reply(`id="${id}"`)
  }

  private tellLine(
    id: string,
    { path, line }: { path: string; line: number },
  ): void {
    const standsOn = this.loaded.get(path)
    if (standsOn)
      this.say(
        `<notify xmlns="urn:debugger_protocol_v1" name="breakpoint_resolved"><breakpoint type="line" resolved="resolved" filename="${attribute(dbgpUriOf(path))}" lineno="${standsOn(line)}" state="enabled" hit_count="0" hit_value="0" id="${id}"></breakpoint></notify>`,
      )
  }

  /** What PHP says of the request it serves. */
  private opening(): Record<string, unknown> {
    const packed = (text: string): string =>
      Buffer.from(text).toString('base64')
    const {
      stamp,
      sapi = 'cli-server',
      cookies = {},
      headers = {},
      members = {},
    } = this.identity.request ?? {}
    const textsOf = (named: Record<string, string>): object[] =>
      Object.entries(named).map(([name, text]) => ({
        names: [packed(name)],
        text: packed(text),
      }))
    return {
      stamp: stamp === undefined ? null : packed(stamp),
      sapi,
      cookies: textsOf(cookies),
      headers: textsOf(headers),
      members: textsOf(members),
    }
  }

  private answerReader(
    reply: (attributes: string, inside: string) => void,
    question: string,
  ): void {
    if (this.readerError !== undefined) {
      reply(
        '',
        `<error code="206"><message><![CDATA[${this.readerError}]]></message></error>`,
      )
      return
    }
    const isOpening = question.includes('HTTP_X_CODEBOOK_REQUEST')
    const answer =
      question === 'kept secrets' ? this.keptSecrets : (this.test ?? null)
    const text = Buffer.from(
      JSON.stringify(isOpening ? this.opening() : answer),
    )
    reply(
      '',
      `<property type="string" size="${text.length}" encoding="base64"><![CDATA[${text.toString('base64')}]]></property>`,
    )
  }
}
