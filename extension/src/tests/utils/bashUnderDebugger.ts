import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  BashDebugServer,
  type BashDebugTarget,
  type BashRunEnd,
} from '../../bashDebugServer'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import { dapFrame } from './fakeLldbDap'
import { removeTestFolder } from './removeTestFolder'

// Node hands this variable to every process it starts, whatever environment that one is given, so a script of a measured run would hold one
// more variable. The coverage of the test process itself goes on: Node read the variable at its start.
delete process.env.NODE_V8_COVERAGE

/** The Bash versions a test runs on: the system's (3.2 on macOS) and a newer one when it is installed. */
export const BASHES = [
  { label: 'the system Bash', path: '/bin/bash' },
  {
    label: 'an installed newer Bash',
    path:
      ['/opt/homebrew/bin/bash', '/usr/local/bin/bash'].find(existsSync) ?? '',
  },
].map((bash) => ({
  ...bash,
  skip: bash.path === '' ? 'no second Bash is installed' : false,
}))

/** The version a Bash names, as `3.2.57`. */
export function bashVersionOf(path: string): string {
  const { stdout } = spawnSync(path, ['-c', 'printf %s "$BASH_VERSION"'])
  return String(stdout)
}

/** A folder with the given files, removed by `dispose`. */
export async function folderWith(files: Record<string, string>): Promise<{
  folder: string
  at(name: string): string
  dispose(): Promise<void>
}> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'codebook-bash-')))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true })
    await writeFile(join(folder, name), text, { mode: 0o755 })
  }
  return {
    folder,
    at: (name) => join(folder, name),
    dispose: (): Promise<void> => removeTestFolder(folder),
  }
}

/**
 * Waits for the process id a script writes with `echo $! >name`, and gives it once its line is whole.
 * Called by tests that signal one job of a script. A file that is still empty would read as 0, and a signal to 0 goes to the test's own process group.
 * @param path - The file.
 * @returns The process id, greater than 1.
 * @example process.kill(await writtenPid(repository.at('a.pid')), 'SIGSTOP')
 */
export async function writtenPid(path: string): Promise<number> {
  const read = (): number =>
    existsSync(path)
      ? Number(/^(\d+)\n$/.exec(readFileSync(path, 'utf8'))?.[1] ?? 0)
      : 0
  await waitUntil(() => read() > 1, `the process id in ${path}`)
  return read()
}

/** The numbers of the lines that carry `# @<mark>`. */
export function markedLines(path: string, mark = 'stop'): number[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line, index) => (line.includes(`# @${mark}`) ? [index + 1] : []))
}

/** What a script gets from its environment. */
export const SCRIPT_ENVIRONMENT = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }

/** What a script gave: both outputs and its end. */
export type BashResult = { exitCode: number; stdout: string; stderr: string }

/** Runs a script without a debugger, to compare with. */
export function runPlainly(options: {
  bash: string
  folder: string
  script: string
  args?: string[]
  env?: Record<string, string>
}): Promise<BashResult> {
  return new Promise((resolve) => {
    const child = spawn(
      options.bash,
      [options.script, ...(options.args ?? [])],
      {
        cwd: options.folder,
        env: { ...SCRIPT_ENVIRONMENT, ...options.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const output = { stdout: '', stderr: '' }
    child.stdout.on('data', (chunk) => (output.stdout += String(chunk)))
    child.stderr.on('data', (chunk) => (output.stderr += String(chunk)))
    child.on('close', (code, signal) =>
      resolve({
        exitCode: code ?? (signal === 'SIGTERM' ? 143 : 137),
        ...output,
      }),
    )
  })
}

/** A pause as a test reads it. */
export type SeenPause = {
  thread: string
  /** The stack, innermost first, as `greet hello.sh:4`. */
  stack: string[]
  request<Body>(command: string, args?: unknown): Promise<Body>
  /** The variables of one scope, a nested one as an object. */
  scope(name: string): Promise<Record<string, unknown>>
}

/** What a debugged run gave. */
export type DebuggedResult = BashResult & {
  stops: string[]
  /** The whole stack of each pause. */
  stacks: string[][]
  /** Why each pause was one, as the editor shows it: the reason, or the description that stands in its place. */
  reasons: string[]
  /** What the editor was told of the run, in order: `stopped 1`, `continued 1` (each with its thread), and each output of the script. */
  told: string[]
  breakpoints: DebugProtocol.Breakpoint[]
  wasKilled: boolean
  /** How the run told its end. */
  end: BashRunEnd | undefined
  /** What the Debug Console showed. */
  console: string
  hadContact: boolean
  server: BashDebugServer
}

/**
 * Runs a script under {@link BashDebugServer} as the editor does, over its framed messages.
 * @param options - The script, the lines to pause on by file, and what to do at a pause: `continue` unless `onPause` answers another request.
 * @returns The output, the exit code and where it paused.
 */
export async function runUnderDebugger(options: {
  bash: string
  folder: string
  script: string
  args?: string[]
  env?: Record<string, string>
  breakpoints: Record<string, number[]>
  target?: Partial<BashDebugTarget>
  onPause?(
    pause: SeenPause,
    count: number,
    server: BashDebugServer,
  ): Promise<string | void>
}): Promise<DebuggedResult> {
  const output = { stdout: '', stderr: '', console: '' }
  const stops: string[] = []
  const stacks: string[][] = []
  const told: string[] = []
  const reasons: string[] = []
  const bound: DebugProtocol.Breakpoint[] = []
  let end: BashRunEnd | undefined
  let hadContact = false
  const server = new BashDebugServer({
    bash: options.bash,
    bashOptions: [],
    script: join(options.folder, options.script),
    scriptName: options.script,
    shownName: options.script,
    citedFiles: [],
    sanitizeValue: (text) => text,
    onContact: () => (hadContact = true),
    onNoContact: () => undefined,
    onEnd: (value) => (end = value),
    ...options.target,
  })
  const waiting = new Map<number, (response: DebugProtocol.Response) => void>()
  let lastSeq = 0
  const request = async <Body>(
    command: string,
    args?: unknown,
  ): Promise<Body> => {
    const seq = (lastSeq += 1)
    const answered = new Promise<DebugProtocol.Response>((resolve) =>
      waiting.set(seq, resolve),
    )
    server.writeStdin(
      dapFrame({ seq, type: 'request', command, arguments: args }),
    )
    const response = await answered
    if (!response.success) throw new Error(response.message)
    return response.body
  }
  const pauseAt = async (threadId: number): Promise<void> => {
    const { threads } = await request<{ threads: DebugProtocol.Thread[] }>(
      'threads',
    )
    const { stackFrames } = await request<{
      stackFrames: DebugProtocol.StackFrame[]
    }>('stackTrace', { threadId })
    const stack = stackFrames.map(
      ({ name, source, line }) =>
        `${name} ${source?.path?.split('/').at(-1)}:${line}`,
    )
    stacks.push(stack)
    const thread = threads[0]?.name ?? ''
    stops.push(
      `${stack[0]}${thread.includes('subshell') ? ' in a subshell' : ''}`,
    )
    const variablesOf = async (
      variablesReference: number,
    ): Promise<Record<string, unknown>> => {
      const { variables } = await request<{
        variables: DebugProtocol.Variable[]
      }>('variables', { variablesReference })
      const entries: Array<[string, unknown]> = []
      for (const variable of variables)
        entries.push([
          variable.name,
          variable.variablesReference > 0
            ? await variablesOf(variable.variablesReference)
            : variable.value,
        ])
      return Object.fromEntries(entries)
    }
    const command = await options.onPause?.(
      {
        thread,
        stack,
        request,
        async scope(name) {
          const { scopes } = await request<{ scopes: DebugProtocol.Scope[] }>(
            'scopes',
            { frameId: 1 },
          )
          const scope = scopes.find((candidate) => candidate.name === name)
          return scope ? variablesOf(scope.variablesReference) : {}
        },
      },
      stops.length,
      server,
    )
    await request(command ?? 'continue', { threadId })
  }
  const terminated = new Promise<void>((resolve, reject) => {
    server.onStdout((frame) => {
      const message = JSON.parse(
        frame.subarray(frame.indexOf('\r\n\r\n') + 4).toString('utf8'),
      )
      if (message.event === 'stopped' || message.event === 'continued')
        told.push(`${message.event} ${message.body.threadId}`)
      if (message.event === 'stopped')
        reasons.push(message.body.description ?? message.body.reason)
      if (message.event === 'output' && message.body.category !== 'console')
        told.push(message.body.output)
      if (message.type === 'response') {
        waiting.get(message.request_seq)?.(message)
        waiting.delete(message.request_seq)
      } else if (message.event === 'output')
        output[message.body.category as 'stdout' | 'stderr' | 'console'] +=
          message.body.output
      else if (message.event === 'stopped')
        pauseAt(message.body.threadId).catch(reject)
      else if (message.event === 'terminated') resolve()
    })
  })
  await request('initialize')
  await request('launch', {
    args: options.args ?? [],
    cwd: options.folder,
    env: { ...SCRIPT_ENVIRONMENT, ...options.env },
  })
  for (const [name, lines] of Object.entries(options.breakpoints)) {
    const body = await request<DebugProtocol.SetBreakpointsResponse['body']>(
      'setBreakpoints',
      {
        source: { path: join(options.folder, name) },
        breakpoints: lines.map((line) => ({ line })),
      },
    )
    bound.push(...body.breakpoints)
  }
  await request('configurationDone')
  await terminated
  return {
    ...output,
    exitCode: end?.exitCode ?? -1,
    wasKilled: end?.wasKilled ?? false,
    end,
    hadContact,
    stops,
    stacks,
    told,
    reasons,
    breakpoints: bound,
    server,
  }
}
