import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import type { PhpEvaluator } from '../../phpDebugTypes'

import { removeTestFolder } from './removeTestFolder'

/** A PHP of this machine and an Xdebug it can load. */
type PhpWithXdebug = {
  php: string
  xdebug: string
  versionId: number
  xdebugVersion: string
}

/** Asks a PHP that reads no settings one thing. @example said('php', ['-r', 'echo 1;']) // => '1' */
function said(php: string, args: readonly string[]): string {
  const { stdout, status } = spawnSync(php, ['-n', ...args], {
    encoding: 'utf8',
  })
  return status === 0 ? stdout.trim() : ''
}

/** Finds a PHP and its Xdebug where a php-test run would: on PATH, then where Laravel Herd keeps them. */
function findPhpWithXdebug(): PhpWithXdebug | undefined {
  const herd = join(homedir(), 'Library/Application Support/Herd/bin')
  const candidates = [...(process.env.PATH ?? '').split(delimiter), herd]
    .map((folder) => join(folder, 'php'))
    .filter(existsSync)
  for (const php of candidates) {
    const [versionId, minor, extensions] = said(php, [
      '-r',
      'echo PHP_VERSION_ID, " ", PHP_MAJOR_VERSION, PHP_MINOR_VERSION, " ", ini_get("extension_dir");',
    ]).split(' ')
    const machine = process.arch === 'arm64' ? 'arm64' : 'x86'
    for (const xdebug of [
      join(extensions ?? '', 'xdebug.so'),
      `/Applications/Herd.app/Contents/Resources/xdebug/xdebug-${minor}-${machine}.so`,
    ].filter(existsSync)) {
      const xdebugVersion = said(php, [
        '-d',
        `zend_extension=${xdebug}`,
        '-d',
        'xdebug.mode=off',
        '-r',
        'echo phpversion("xdebug");',
      ])
      if (xdebugVersion.startsWith('3.'))
        return { php, xdebug, xdebugVersion, versionId: Number(versionId) }
    }
  }
  return undefined
}

const found = findPhpWithXdebug()

/** The oldest PHP with property hooks and lazy objects, as {@link skipBelow} takes one. */
export const PHP_8_4 = 80_400
/** The oldest PHP that keeps what is marked as sensitive out of a trace. */
export const PHP_8_2 = 80_200

/** Why a test that needs a real PHP is skipped here, or `false`. @param versionId - The oldest PHP that can read the test's program. */
export function skipBelow(versionId = 80_100): string | false {
  if (!found) return 'no PHP with Xdebug on this machine'
  return found.versionId < versionId
    ? `the PHP of this machine is older than ${versionId}`
    : false
}

/** Why a test whose program needs an extension of PHP is skipped here, or `false`. */
export function skipWithout(extension: string): string | false {
  return (
    skipBelow() ||
    (said(found!.php, [
      '-r',
      `echo (int) extension_loaded('${extension}');`,
    ]) !== '1' &&
      `the PHP of this machine has no ${extension}`)
  )
}

/** Whether this machine's Xdebug counts a call that `__call` stands in for as two frames; Xdebug 3.3 and later count one, as PHP does. */
export const COUNTS_CALL_TWICE = /^3\.[0-2]\./.test(found?.xdebugVersion ?? '')

/** Speaks as much DBGp as a test needs: commands in order, each with the text of its answer. */
class TestConnection {
  private pending = Buffer.alloc(0)
  private readonly waiting = new Map<string, (xml: string) => void>()
  private count = 0

  constructor(private readonly socket: Socket) {
    socket.on('data', (chunk) => this.receive(chunk))
    // PHP can end with a reset connection, which its exit tells better.
    socket.on('error', () => undefined)
    socket.on('close', () => {
      for (const settle of this.waiting.values()) settle('<closed/>')
      this.waiting.clear()
    })
  }

  private receive(chunk: Buffer): void {
    this.pending = Buffer.concat([this.pending, chunk])
    for (;;) {
      const lengthEnd = this.pending.indexOf(0)
      const length = Number(this.pending.subarray(0, Math.max(0, lengthEnd)))
      const end = lengthEnd + 1 + length
      if (lengthEnd === -1 || this.pending.length <= end) return
      const xml = this.pending.subarray(lengthEnd + 1, end).toString()
      this.pending = this.pending.subarray(end + 1)
      const id = /transaction_id="(\d+)"/.exec(xml)?.[1] ?? ''
      this.waiting.get(id)?.(xml)
      this.waiting.delete(id)
    }
  }

  send(command: string, data?: string): Promise<string> {
    const id = String(++this.count)
    const [name, ...options] = command.split(' ')
    const words = [name, '-i', id, ...options]
    if (data !== undefined)
      words.push('--', Buffer.from(data).toString('base64'))
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.socket.write(`${words.join(' ')}\0`)
    })
  }

  /** Evaluates one expression, as Codebook's own connection does. */
  async evaluate(expression: string): Promise<string> {
    const xml = await this.send('eval', expression)
    const property =
      /<property [^>]*type="string"[^>]*>(?:<!\[CDATA\[([^\]]*)\]\]>|([^<]*))/.exec(
        xml,
      )
    if (!property) throw new Error(`PHP refused the expression: ${xml}`)
    const text = property[1] ?? property[2] ?? ''
    return Buffer.from(text, 'base64').toString()
  }
}

/** A frame as Xdebug names it, the paused one first. */
export type XdebugFrame = { where: string; line: number }

/** What a program gave: what the test read at each pause, and how it went on. */
export type PhpProgramResult<Read> = {
  read: Read[]
  exitCode: number | null
  output: string
}

/**
 * Runs a PHP program under its real Xdebug and pauses it each time it reaches the line marked `// @stop`, so a test can ask Codebook's reader there.
 *
 * Why it exists: only a real pause shows whether the reader leaves a program as it was. Nothing of the machine's PHP settings is read.
 * Called by the tests with real PHP; they are skipped where {@link skipBelow} says so.
 *
 * @param program - The files by name; `main.php` is started.
 * @param read - Reads at a pause; the program goes on when it settles.
 * @param settings - Settings of PHP for this run.
 * @returns What was read at each pause, and the program's end.
 * @example await atPhpStop({ 'main.php': '<?php $sum = 480;\necho $sum; // @stop' }, (evaluator) => new PhpValueReader(evaluator, { mask }).at('$sum'))
 */
export async function atPhpStop<Read>(
  program: Record<string, string>,
  read: (evaluator: PhpEvaluator, stack: XdebugFrame[]) => Promise<Read>,
  settings: Record<string, string> = {},
): Promise<PhpProgramResult<Read>> {
  if (!found) throw new Error('No PHP with Xdebug on this machine.')
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'codebook-reader-')))
  for (const [name, text] of Object.entries(program)) {
    await mkdir(dirname(join(folder, name)), { recursive: true })
    await writeFile(join(folder, name), text)
  }
  const reads: Read[] = []
  const failures: unknown[] = []
  const debug = async (socket: Socket): Promise<void> => {
    const connection = new TestConnection(socket)
    await connection.send('feature_set -n max_data -v 0')
    for (const name of Object.keys(program)) {
      const lines = readFileSync(join(folder, name), 'utf8').split('\n')
      for (const [index, line] of lines.entries())
        if (line.includes('// @stop'))
          await connection.send(
            `breakpoint_set -t line -f file://${join(folder, name)} -n ${index + 1}`,
          )
    }
    let state = await connection.send('run')
    while (state.includes('status="break"')) {
      const stack = await connection.send('stack_get')
      const frames = Array.from(
        stack.matchAll(/<stack [^>]*>/g),
        ([frame]) => ({
          where: (/where="([^"]*)"/.exec(frame)?.[1] ?? '').replaceAll(
            '&gt;',
            '>',
          ),
          line: Number(/lineno="(\d+)"/.exec(frame)?.[1]),
        }),
      )
      try {
        const evaluator: PhpEvaluator = {
          stack: frames,
          evaluate: (expression) => connection.evaluate(expression),
        }
        reads.push(await read(evaluator, frames))
      } catch (error) {
        failures.push(error)
      }
      state = await connection.send('run')
    }
    if (state.includes('status="stopping"')) await connection.send('run')
  }
  const listener = createServer((socket) => void debug(socket))
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  const { port } = listener.address() as AddressInfo
  const options = Object.entries({
    zend_extension: found.xdebug,
    'xdebug.mode': 'debug',
    'xdebug.start_with_request': 'yes',
    'xdebug.client_host': '127.0.0.1',
    'xdebug.client_port': String(port),
    'xdebug.log_level': '0',
    display_errors: 'stderr',
    ...settings,
  }).flatMap(([name, value]) => ['-d', `${name}=${value}`])
  const child = spawn(found.php, ['-n', ...options, join(folder, 'main.php')], {
    cwd: folder,
    // Nothing of this machine's Xdebug or PHP settings, nor of the coverage of the test run.
    env: { PATH: process.env.PATH, HOME: homedir() },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => (output += String(chunk)))
  child.stderr.on('data', (chunk) => (output += String(chunk)))
  const exitCode = await new Promise<number | null>((resolve) =>
    child.on('close', resolve),
  )
  listener.close()
  await removeTestFolder(folder)
  if (failures.length > 0) throw failures[0]
  return { read: reads, exitCode, output }
}
