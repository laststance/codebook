import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { DEBUGGED_PROCESS_LEFTOVER_KILL_WAIT_MS } from './constants'
import { DebuggedProcess } from './debuggedProcess'
import { StudyError } from './errors'
import type { PhpPassedHits } from './laravelRunTypes'
import { LaravelServerBase } from './laravelServerBase'
import type { LaravelOutputChannel } from './laravelServerOutput'
import { waitUntil } from './runtimeSupport/utils/waitUntil'

/**
 * Laravel's web server without a debugger: for a page run whose stops all lie in the page, and for the sign-in of a saved session.
 *
 * Why it exists: neither needs an Xdebug, and the learner's own must not stay in the way: one that starts by itself would hold each request until their editor answers.
 * Made by {@link createLaravelServer} for a plan without a PHP stop.
 *
 * @example
 * const server = new PlainLaravelServer(input)
 * await server.start(signal)
 * await server.stop() // => {}
 */
export class PlainLaravelServer extends LaravelServerBase {
  private php?: DebuggedProcess
  /** Settles once PHP ended and its group was cleared. */
  private phpOver: Promise<void> = Promise.resolve()

  protected async startPhp(
    environment: Readonly<Record<string, string>>,
  ): Promise<number> {
    const { plan } = this.input
    const child = spawn(plan.php.php, this.serverArguments, {
      cwd: join(plan.packageRoot, 'public'),
      env: { ...environment, XDEBUG_MODE: 'off' },
      // Its own process group: the workers are forks in it, and what a request starts is too.
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const { pid, stdout, stderr } = child
    let startError = 'the system did not start it'
    child.on('error', (error) => (startError = error.message))
    if (pid === undefined) {
      await new Promise((resolve) => setImmediate(resolve))
      this.output.write('stderr', `${startError}\n`)
      throw this.notStarted()
    }
    const follow = (channel: LaravelOutputChannel, stream: typeof stdout) =>
      stream
        .setEncoding('utf8')
        .on('data', (text: string) => this.output.write(channel, text))
    follow('stdout', stdout)
    follow('stderr', stderr)
    this.phpOver = new Promise((resolve) => {
      this.php = new DebuggedProcess(child, pid, {
        isPaused: () => false,
        endsWithLeader: true,
        onEnd: ({ exitCode, leftGroup }) => {
          this.phpEnded({ exitCode }, leftGroup)
          resolve()
        },
      })
    })
    return pid
  }

  protected async endPhp(): Promise<number | undefined> {
    const { php } = this
    if (!php) return undefined
    php.askToEnd()
    await this.phpOver
    if (!php.isGone()) {
      php.signal('SIGKILL')
      await waitUntil(
        () => php.isGone(),
        "the end of PHP's web server",
        DEBUGGED_PROCESS_LEFTOVER_KILL_WAIT_MS,
      ).catch(() => undefined)
    }
    return php.isGone() ? undefined : php.pid
  }

  protected entryHeaders(): Record<string, string> {
    return {}
  }

  /** An answer is all there is to prove. */
  protected checkEntryRequest(): void {}

  async continuePause(): Promise<void> {
    throw new StudyError(
      'STALE_PAUSE',
      'PHP runs without a debugger in this run, so it stands at no stop.',
    )
  }

  /** Without a debugger PHP stands nowhere. */
  readonly isJudgingBreak = false

  retire(): void {}

  passedHits(): PhpPassedHits {
    return {}
  }
}
