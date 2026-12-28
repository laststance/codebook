import type { DbgpFrame, DbgpInit } from './dbgpConnection'
import type { PhpProcessRole } from './phpDebugTypes'
import { isInProcessGroup } from './utils/isInProcessGroup'
import { isSameSecret } from './utils/isSameSecret'

/** The function PHPUnit's own template begins an isolated test with. */
const ISOLATED_TEST = '__phpunit_run_isolated_test'
const MAIN = '{main}'

/** The stacks that tell what a process is. */
type SeenStacks = {
  /** Right after it connected. */
  atStart: readonly DbgpFrame[]
  /** At its break. */
  now?: readonly DbgpFrame[]
}

/**
 * What a connection is, by its first packet.
 * - `admitted`: a process of this run, and its only open connection
 * - `stranger`: it does not name the run's token
 * - `second`: a process of this run that has an open connection already
 * - `other-group`: it names the token and left the process group, so a Stop would not reach it
 */
export type PhpAdmission = 'admitted' | 'stranger' | 'second' | 'other-group'

/**
 * The PHP processes of one run: which connections are its own, and which part of the run each process is.
 *
 * Why it exists: any program of the machine can connect to Codebook's port, and a process id is only a claim of whoever connects. A run's own process names the run's token and stands in the run's process group. It has one connection at a time and can have several one after the other: PHP connects for a preload script and then for the program, and `php -S` for each request. A forked process has the class, the method and the data set of the test it was forked from, so its part is told by how it connected and by nothing it says.
 * Used by {@link PhpDebugServer}, and by {@link PhpRequestDebugServer} for whose a connection is.
 *
 * @example
 * const processes = new PhpProcesses(target.connectionToken)
 * await processes.admit(init, child.pid) // => 'admitted'
 * processes.roleOf(init.processId, { atStart: [] }) // => 'runner'
 */
export class PhpProcesses {
  /** Every process with an open connection, also one under check. */
  private readonly connected = new Set<number>()
  private readonly threadIds = new Map<number, number>()
  /** What the system said of a process, for {@link PhpProcesses.isOfRun}. */
  private readonly groupAnswers = new Map<number, boolean>()
  private runner?: number
  private hasRunnerEnded = false

  /**
   * @param token - What each PHP of the run got as `DBGP_COOKIE`.
   * @param isInGroup - Says whether a process stands in a group, `undefined` when nobody knows; the system unless a test names its own.
   */
  constructor(
    private readonly token: string,
    private readonly isInGroup: typeof isInProcessGroup = isInProcessGroup,
  ) {}

  /** Whether the runner told that its last statement ran. */
  get hasRunnerSaidEnd(): boolean {
    return this.hasRunnerEnded
  }

  /**
   * Decides over a connection by its first packet.
   * @param init - The first packet.
   * @param startedProcess - The process Codebook started; it leads the run's process group.
   * @returns Whether it is followed, or why not. One that is not is closed without a command.
   */
  async admit(init: DbgpInit, startedProcess: number): Promise<PhpAdmission> {
    const { processId } = init
    if (!this.namesToken(init)) return 'stranger'
    if (this.connected.has(processId)) return 'second'
    // Known from here on, so a second connection cannot pass while the first is checked.
    this.connected.add(processId)
    if (await this.standsInGroup(processId, startedProcess)) return 'admitted'
    this.connected.delete(processId)
    return 'other-group'
  }

  /**
   * Tells whether a connection is one of this run's processes, for a server whose processes connect for each request: a process is looked up once, and a new connection of it is no second one beside the last.
   * Called by {@link PhpRequestDebugServer} for each connection.
   * @param init - The first packet.
   * @param startedProcess - The process Codebook started; it leads the run's process group.
   * @returns `false` for one without the run's token, and for a process that stands in another group.
   */
  async isOfRun(init: DbgpInit, startedProcess: number): Promise<boolean> {
    const { processId } = init
    if (!this.namesToken(init)) return false
    const known = this.groupAnswers.get(processId)
    if (known !== undefined) return known
    const answer = await this.standsInGroup(processId, startedProcess)
    this.groupAnswers.set(processId, answer)
    return answer
  }

  private namesToken({ token = '' }: DbgpInit): boolean {
    return isSameSecret(token, this.token)
  }

  /** Whether a process that has the run's token stands in the run's group. Where the system gives no answer the token stands alone: only processes of this run have it. */
  private async standsInGroup(
    processId: number,
    startedProcess: number,
  ): Promise<boolean> {
    return (
      processId === startedProcess ||
      (await this.isInGroup(processId, startedProcess)) !== false
    )
  }

  /** A process told that its last statement ran. Called before it is let go, since it can connect again from then on. */
  ended(processId: number): void {
    this.connected.delete(processId)
    if (processId === this.runner) this.hasRunnerEnded = true
  }

  /** The connection of a process closed without a word; what it connects with next is its first one again. */
  lost(processId: number): void {
    this.connected.delete(processId)
  }

  /**
   * Gives the place of a runner that ended to a process that connected before its first statement: a preload script ran first, or a wrapper of `php` asked PHP something before it started PHPUnit.
   * Called for each such process while the program Codebook started still runs.
   * @param processId - An admitted process.
   * @param startedProcess - The process Codebook started. When that one was the runner, no other process follows it: PHPUnit ran in it.
   */
  succeedRunner(processId: number, startedProcess: number | undefined): void {
    if (!this.hasRunnerEnded) return
    if (this.runner === startedProcess && processId !== startedProcess) return
    this.runner = processId
    this.hasRunnerEnded = false
  }

  /** The number of a process in the editor, the same for each of its connections. */
  threadIdOf(processId: number): number {
    const threadId = this.threadIds.get(processId) ?? this.threadIds.size + 1
    this.threadIds.set(processId, threadId)
    return threadId
  }

  /**
   * Says which part of the run a process is.
   * @param processId - An admitted process.
   * @param stacks - Its stack right after the features, and at a break that one too.
   * @returns `isolated-test` only from its first break on; before it nothing tells it from another program.
   */
  roleOf(processId: number, { atStart, now = [] }: SeenStacks): PhpProcessRole {
    // A fork connects in the middle of the stack it was forked with.
    if (atStart.length > 0) return 'other'
    this.runner ??= processId
    if (processId === this.runner) return 'runner'
    const [first, second] = now.toReversed()
    return first?.where === MAIN && second?.where === ISOLATED_TEST
      ? 'isolated-test'
      : 'other'
  }
}
