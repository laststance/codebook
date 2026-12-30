import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

import {
  NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE,
  NODE_SERVER_GROUP_EXIT_POLL_MS,
  NODE_SERVER_READY_TIMEOUT_MS,
  NODE_SERVER_STOP_DEADLINE_MS,
  OWNED_API_SERVER_OUTPUT_SETTLE_MS,
  PROCESS_OUTPUT_EVENT_LIMIT_CHARS,
} from './constants'
import type { Named } from './domainTypes'
import { StudyError } from './errors'
import {
  withDefaultNodeLoader,
  type NodeServerConfiguration,
} from './nodeServerConfigSchemas'
import type { Cdp } from './runtimeSupport/cdp'
import { waitUntil } from './runtimeSupport/utils/waitUntil'
import type { LoopbackHost } from './utils/acceptsLoopbackConnection'
import { assertNodeServerPortFree } from './utils/assertNodeServerPortFree'
import type { ProcessOutputEvent } from './utils/captureProcessOutput'
import {
  confirmLaunchedGroup,
  type LaunchedGroupVerdict,
} from './utils/confirmLaunchedGroup'
import { knownFormsOf } from './utils/createKnownValueMask'
import { createNoticeLineDetector } from './utils/createNoticeLineDetector'
import {
  hidePrivatePaths,
  serverExitedError,
  serverNotListeningError,
} from './utils/describeNodeServerRunFailure'
import { findPortOccupant } from './utils/findPortOccupant'
import { isProcessGone } from './utils/isProcessGone'
import { isProcessGroupGone } from './utils/isProcessGroupGone'
import {
  launchNodeServer,
  type NodeServerCloseOptions,
  type NodeServerExit,
} from './utils/launchNodeServer'
import { maskRunSecrets } from './utils/maskRunSecrets'
import {
  beginReleaseOfOwnedDevelopmentPort,
  claimOwnedDevelopmentPort,
  releaseOwnedDevelopmentPort,
  type OwnedDevelopmentPortClaim,
} from './utils/ownedDevelopmentPorts'
import { readListeningPortsOfProcess } from './utils/readListeningPortsOfProcess'
import { readProcessCwd } from './utils/readProcessCwd'
import { readProcessStart } from './utils/readProcessStart'
import {
  resolveNodeServerLaunch,
  type ResolvedNodeServerLaunch,
} from './utils/resolveNodeServerLaunch'
import type { CauseRoots } from './utils/sanitizeCause'
import { signalProcessGroup } from './utils/signalProcessGroup'
import { verifyListenerOwnership } from './utils/verifyListenerOwnership'
import { verifyNodeTestInspectorOwnership } from './utils/verifyNodeTestInspectorOwnership'
import { readInspectorThreadIdentity } from './utils/verifyServerInspectorOwnership'
import { waitForServerReadiness } from './utils/waitForServerReadiness'
import { withoutInspectorBanner } from './utils/withoutInspectorBanner'

/** The declaration fields an owned API server needs: where it runs, what it runs, how it is loaded (Node only: no `apiServer` declaration accepts `bun`, and only an extension's own server `ts-node`) and the port its own code listens on. */
type OwnedApiServerDeclaration = Pick<
  NodeServerConfiguration,
  'packageRoot' | 'entry' | 'port'
> & { loader?: 'tsx' | 'ts-node' | 'node' }

/** What {@link OwnedApiServer.check} is given. */
export type OwnedApiServerInput = {
  /** The opened repository's real root. */
  workspace: string
  declaration: OwnedApiServerDeclaration
  /** The external Node executable and its version. */
  node: { executable: string; version: string }
  /** Journals `node-server.*` events of the launch and the close. */
  record: (type: string, detail?: unknown) => unknown
  /** Receives each masked, stamped output chunk at once. */
  onOutput?: (event: ProcessOutputEvent) => void | Promise<void>
  /** The values the learner typed during the run, read at every output chunk (the set grows after the launch); they are masked in every form a server may echo. */
  secrets?: () => ReadonlySet<string>
  /**
   * The run's full masking, applied to the whole captured output before {@link OwnedApiServer.outputTailNow} cuts it, so a bound never falls inside a value the mask hides.
   * Absent: the launcher's live mask alone has masked the capture.
   */
  maskText?: (text: string) => string
  /**
   * Called when Node's debugger-disconnect notice appeared as a complete stderr line (read on the raw stream, before masking) and the process is confirmed to be ending: it listens on nothing but its inspector.
   * An application line that merely repeats the notice while the API still listens never calls it (`api-server.notice-ignored` is journaled instead).
   */
  onDebuggerDisconnectNotice?: () => void | Promise<void>
  /** Called with the byte count of held output that was dropped instead of published. */
  onWithheld?: (bytes: number) => void
  /** The private roots the output must not carry. */
  privateRoots?: CauseRoots
  /** Cancels the checks. */
  signal?: AbortSignal
  /** Delivers a signal to the API's group; {@link signalProcessGroup} unless a test names its own. */
  signalGroup?: typeof signalProcessGroup
  /** Tells whether the group id still belongs to the launched server, before every signal; {@link confirmLaunchedGroup} on the launch's start time unless a test names its own. */
  confirmGroup?: () => Promise<LaunchedGroupVerdict>
  /** How long the listener may take to appear, in running time; {@link NODE_SERVER_READY_TIMEOUT_MS} unless a test names its own. */
  readyTimeoutMs?: number
  /** The clock that time is measured with, in milliseconds; `performance.now()` unless the run has one that stands still while its server is paused. */
  now?: () => number
  /** The file URL of a preload that Node imports before the loader and the entry; absent for a server that is followed by its page alone. */
  preload?: string
}

/** How the API process ended: the leader's exit and the masked last output. */
export type OwnedApiServerExit = NodeServerExit & {
  /** The server's last output, learner secrets masked and private paths hidden ({@link hidePrivatePaths}), cut to {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS}. */
  outputTail: string
}

/**
 * Node's own number of a JavaScript thread (`worker_threads.threadId`), 0 for the main thread; the debug protocol knows nothing of it.
 * Made by Node; {@link readInspectorThreadIdentity} reads it in the launched process.
 * @example 0
 */
type WorkerThreadId = Named<number, 'WorkerThreadId'>

/** What {@link OwnedApiServer.verifyInspector} proves: the inspected JavaScript thread is the launched process's main thread, in its folder and group. */
type OwnedApiServerIdentity = {
  pid: number
  processGroup: number
  /** The API's real package root. */
  workspace: string
  isMainThread: boolean
  threadId: WorkerThreadId
}

/** The loopback endpoint the API accepts on, with its listener verified as the launched process's. */
type OwnedApiServerListener = { host: LoopbackHost; port: number }

/**
 * Builds the live mask of the launcher: every member reads the learner's secrets at call time, so a value typed after the launch is masked from then on.
 * Called by the launch of {@link OwnedApiServer.check}.
 * @param secrets - Reads the run's current secret values.
 * @param onWithheld - Told the byte count of dropped held output.
 * @returns The mask the launcher applies before output is journaled or stored.
 * @example
 * buildLiveMask(() => new Set(['hunter2']), () => undefined).mask('pw hunter2') // => 'pw [masked]'
 */
function buildLiveMask(
  secrets: () => ReadonlySet<string>,
  onWithheld: (bytes: number) => void,
) {
  const current = knownFormsOf(secrets)
  return {
    mask: (text: string): string =>
      secrets().size === 0 ? text : maskRunSecrets(text, current().forms),
    holdback: (): number => (secrets().size === 0 ? 0 : current().longest),
    forms: (): readonly string[] =>
      secrets().size === 0 ? [] : [...current().forms],
    onWithheld,
  }
}

/** An API launch that passed the side-effect-free checks ({@link OwnedApiServer.check}); nothing is spawned until {@link CheckedApiServer.launch}. */
export type CheckedApiServer = {
  /** The real package root and entry the launch will run. */
  resolved: ResolvedNodeServerLaunch
  /** Spawns `node --inspect-brk=127.0.0.1:0 --require <Codebook's baseline switch> [--import <loader>] <entry>`; the process stays paused before its first line. */
  launch(): Promise<OwnedApiServer>
}

/**
 * One API process a browser run owns (Issue #258): checked, launched under `--inspect-brk`, verified over its inspector, released by the run's debugger, waited for on its declared port, and ended (kill-first when a pause is held, or normally).
 * Why: the browser run attaches a debugger to the learner's own API; this class wraps {@link launchNodeServer} (arguments, environment, group, output capture and close unchanged) and adds the pieces the browser run needs that the node-server run keeps privately.
 * Called by the browser run's API preparation and cleanup. Failures are the node-server run's {@link StudyError} codes: `NODE_SERVER_SOURCE_REFUSED`, `PORT_UNAVAILABLE`, `SERVER_EXITED`, `SERVER_NOT_LISTENING`, `LISTENER_NOT_OWNED`, `PORT_OWNER_UNKNOWN`.
 * @example
 * const checked = await OwnedApiServer.check(input)
 * const api = await checked.launch()
 * const endpoint = await api.inspectorEndpoint(signal)
 */
export class OwnedApiServer {
  /** The launched process id. */
  readonly pid: number
  /** The launched process group's id (the leader's pid). */
  readonly processGroup: number
  /** The API's real package root. */
  readonly packageRoot: string
  /** The declared port the API's own code listens on. */
  readonly port: number
  private inspectorPort?: number
  private exitFact?: Promise<OwnedApiServerExit>
  private closing?: Promise<OwnedApiServerExit>
  private killedFirst = false
  /** Set once the group was observed gone: from then on its id may belong to an unrelated group, so nothing signals it. */
  private groupObservedGone = false
  /** The leader's start as read at launch, for the identity check before every signal. */
  private readonly launchedStart: Promise<string | undefined>

  private constructor(
    private readonly launched: Awaited<ReturnType<typeof launchNodeServer>>,
    private readonly input: OwnedApiServerInput,
    resolved: ResolvedNodeServerLaunch,
    private readonly claim: OwnedDevelopmentPortClaim,
  ) {
    if (launched.pid === undefined)
      throw new Error('The API server process did not start.')
    this.pid = launched.pid
    this.processGroup = launched.pid
    this.packageRoot = resolved.packageRoot
    this.port = input.declaration.port
    this.launchedStart = readProcessStart(launched.pid).catch(() => undefined)
  }

  /**
   * Checks the launch without any side effect: the real package root, entry and loader on disk, and the declared port free.
   * @param input - The repository, the declaration, the Node, the journal and the live mask ({@link OwnedApiServerInput}).
   * @returns The checked launch.
   * @throws `NODE_SERVER_SOURCE_REFUSED` for a path or loader that is missing or leaves the repository; `PORT_UNAVAILABLE` for a taken port.
   * @example const checked = await OwnedApiServer.check(input)
   */
  static async check(input: OwnedApiServerInput): Promise<CheckedApiServer> {
    const { declaration } = input
    const resolved: ResolvedNodeServerLaunch = {
      ...(await resolveNodeServerLaunch(
        input.workspace,
        withDefaultNodeLoader({
          packageRoot: declaration.packageRoot,
          entry: declaration.entry,
          loader: declaration.loader,
        }),
      )),
      ...(input.preload === undefined
        ? {}
        : { requestContextPreload: input.preload }),
    }
    await assertNodeServerPortFree({
      port: declaration.port,
      signal: input.signal,
      findPortOccupant,
    })
    return {
      resolved,
      launch: async () => {
        const claim = claimOwnedDevelopmentPort(declaration.port)
        // The notice is read from the raw stderr lines; the instance exists once the launch returned.
        let owner: OwnedApiServer | undefined
        const noticeDetector = input.onDebuggerDisconnectNotice
          ? createNoticeLineDetector(
              NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE,
              () => void owner?.forwardDisconnectNotice(),
            )
          : undefined
        try {
          const launched = await launchNodeServer(
            {
              ...resolved,
              workspace: input.workspace,
              node: input.node,
              // Both channels wait for a value that is still arriving; without this their lines would change places.
              keepsArrivalOrder: true,
              ...(input.privateRoots
                ? { privateRoots: input.privateRoots }
                : {}),
              ...(input.secrets
                ? {
                    knownValues: buildLiveMask(
                      input.secrets,
                      input.onWithheld ?? ((): void => undefined),
                    ),
                  }
                : {}),
              ...(noticeDetector
                ? {
                    onRawText: (channel: string, text: string): void => {
                      if (channel === 'stderr') noticeDetector.write(text)
                    },
                  }
                : {}),
            },
            input.record,
            input.onOutput,
          )
          owner = new OwnedApiServer(launched, input, resolved, claim)
          return owner
        } catch (error) {
          // A launch that never produced a server holds no port.
          releaseOwnedDevelopmentPort(claim)
          throw error
        }
      },
    }
  }

  /**
   * Passes the debugger-disconnect notice on once the process is confirmed to be ending.
   * The notice is text the application controls, so it counts only when the process listens on nothing but its inspector; otherwise it is journaled as ignored.
   * Called by the raw stderr detector of {@link OwnedApiServer.check}'s launch.
   * @example await api.forwardDisconnectNotice()
   */
  private async forwardDisconnectNotice(): Promise<void> {
    if (this.closing || this.launched.exitedEvent()) return
    const ports = await readListeningPortsOfProcess(this.pid).catch(
      () => undefined,
    )
    // An unreadable listener table proves nothing, so the notice is not trusted either.
    if (!ports || ports.some((port) => port !== this.inspectorPort)) {
      this.input.record('api-server.notice-ignored', { pid: this.pid })
      return
    }
    await Promise.resolve(this.input.onDebuggerDisconnectNotice?.()).catch(
      () => undefined,
    )
  }

  /**
   * Waits for the inspector announcement of this very process.
   * @param signal - Cancels the wait.
   * @returns The `ws://127.0.0.1:<port>/<id>` endpoint.
   * @throws When the process exits first or announces nothing in time.
   * @example await api.inspectorEndpoint(signal) // => 'ws://127.0.0.1:58209/543bb4f3-…'
   */
  async inspectorEndpoint(signal: AbortSignal): Promise<string> {
    const endpoint = await this.launched.inspectorEndpoint(signal)
    this.inspectorPort = Number(new URL(endpoint).port)
    return endpoint
  }

  /**
   * Proves an inspector is the launched process's main thread: its cwd is the API's real package root, its pid is in the launched group, and it is the main JavaScript thread (E-2).
   * @param inspector - The connected inspector, paused at the entry.
   * @param signal - Cancels the check.
   * @returns The identity the browser run's server selection filters on.
   * @throws When the process ended, the inspector is foreign, or an answer is malformed.
   * @example (await api.verifyInspector(cdp, signal)).isMainThread // => true
   */
  async verifyInspector(
    inspector: Pick<Cdp, 'request'>,
    signal: AbortSignal,
  ): Promise<OwnedApiServerIdentity> {
    const assertRunning = (): void => {
      if (this.launched.exitedEvent() || this.closing)
        throw new Error(
          'Owned API server is unavailable for inspector verification',
        )
    }
    const owner = await verifyNodeTestInspectorOwnership(
      inspector,
      this.packageRoot,
      this.processGroup,
      signal,
      assertRunning,
    )
    const thread = await readInspectorThreadIdentity(
      inspector,
      signal,
      assertRunning,
    )
    return { ...owner, ...thread }
  }

  /**
   * Waits until the launched process accepts on the declared port and the listener is its own, racing its exit and the ready bound.
   * Called after the browser run released the entry pause.
   * @param signal - Cancels the wait.
   * @returns The accepted loopback endpoint.
   * @throws `SERVER_EXITED` when the process exits first; `SERVER_NOT_LISTENING` when the bound passes (naming another port the process listens on, if any); `LISTENER_NOT_OWNED` or `PORT_OWNER_UNKNOWN` for a listener that is not the launched group's.
   * @example await api.waitForListener(signal) // => { host: '127.0.0.1', port: 4100 }
   */
  async waitForListener(signal: AbortSignal): Promise<OwnedApiServerListener> {
    const stopProbing = new AbortController()
    const probeSignal = AbortSignal.any([signal, stopProbing.signal])
    const now = this.input.now ?? ((): number => performance.now())
    const deadline =
      now() + (this.input.readyTimeoutMs ?? NODE_SERVER_READY_TIMEOUT_MS)
    try {
      const outcome = await Promise.race([
        waitForServerReadiness({
          port: this.port,
          hasTimeLeft: () => now() < deadline,
          signal: probeSignal,
        }),
        this.launched.whenExitEvent().then(() => 'exited' as const),
      ])
      if (outcome === 'exited') throw await this.exitError()
      if (!outcome) {
        // The bound and the exit can coincide: a process that already exited is the failure, not a silent port.
        if (this.launched.exitedEvent()) throw await this.exitError()
        throw await this.notListeningError()
      }
      const verdict = await verifyListenerOwnership({
        port: this.port,
        selectedHost: outcome.host,
        ownerPid: this.pid,
        processGroup: this.processGroup,
        acceptedWithoutListener: true,
      })
      if (!verdict.owned) throw new StudyError(verdict.code, verdict.message)
      return { host: outcome.host, port: this.port }
    } finally {
      // Ends a probe round that lost the race.
      stopProbing.abort()
    }
  }

  /** Delivers a signal to the group through the input's {@link OwnedApiServerInput.signalGroup} or {@link signalProcessGroup}. */
  private readonly signal = (group: number, signal: NodeJS.Signals): void =>
    (this.input.signalGroup ?? signalProcessGroup)(group, signal)

  /**
   * Tells whether the launched group has ended, and remembers it: a group id is reusable only after its group is gone, so an observation of "gone" holds for good and no signal follows it.
   * Called before every signal of {@link killIfPaused} and {@link close}.
   * @returns `true` once the group was observed gone.
   * @example if (!this.isGroupGone()) this.signal(this.processGroup, 'SIGKILL')
   */
  private isGroupGone(): boolean {
    this.groupObservedGone ||= isProcessGroupGone(this.processGroup)
    return this.groupObservedGone
  }

  /**
   * Confirms the group id is still the launched server's before a signal: a leader that exited may have left its id to an unrelated group.
   * Called by {@link killIfPaused} before its SIGKILL and by every signal of {@link close}, retries included.
   * @returns `launched` to signal; any other verdict leaves the group alone.
   * @example if ((await this.confirmGroup()) === 'launched') this.signal(this.processGroup, 'SIGKILL')
   */
  private async confirmGroup(): Promise<LaunchedGroupVerdict> {
    const verdict = this.input.confirmGroup
      ? await this.input.confirmGroup()
      : await confirmLaunchedGroup({
          pid: this.pid,
          startedAt: await this.launchedStart,
          leaderExited: this.launched.exitedEvent() !== undefined,
          readProcessStart,
          readProcessCwd,
          isGroupGone: (group) => isProcessGroupGone(group),
          isProcessGone,
        })
    // A gone or replaced group is no longer the launched one: from now on nothing signals the id and the stop's waits end.
    if (verdict === 'gone' || verdict === 'replaced')
      this.groupObservedGone = true
    return verdict
  }

  /** Builds `SERVER_NOT_LISTENING`, naming a port the process listens on instead of the declared one. */
  private async notListeningError(): Promise<StudyError> {
    const ports = await readListeningPortsOfProcess(this.pid).catch(() => [])
    return serverNotListeningError(
      this.port,
      ports.find((port) => port !== this.port && port !== this.inspectorPort),
    )
  }

  /**
   * The exit fact, usable at any time: settles when the leader exits, with its code or signal and the masked last output.
   * The browser run's failure arbiter prefers it over a transport loss (E-6).
   * @returns The exit fact; it never rejects.
   * @example (await api.whenExited()).exitCode // => 5
   */
  whenExited(): Promise<OwnedApiServerExit> {
    this.exitFact ??= (async () => {
      const exit = await this.launched.whenExitEvent()
      // Let the output pipes drain so the tail holds the last line; a descendant holding them open cannot delay it past the bound.
      await Promise.race([
        this.launched.whenExited(),
        delay(OWNED_API_SERVER_OUTPUT_SETTLE_MS),
      ])
      return {
        ...exit,
        outputTail: this.outputTailNow(),
      }
    })()
    return this.exitFact
  }

  /**
   * The API's last output right now: masked ({@link OwnedApiServerInput.maskText} and the learner secrets), private paths hidden, Node's inspector banner dropped, then cut to {@link PROCESS_OUTPUT_EVENT_LIMIT_CHARS} at a line start.
   *
   * Readable while the API runs and after it exits, so a failed operation can show what the API printed without waiting for the exit.
   * It reads the launcher's live redacted capture, so output held back for a secret is excluded and the tail is never longer than what the live mask published.
   * Called by {@link OwnedApiServer.whenExited} for the exit tail and by the run's view and error builders on a failure.
   * @returns The masked, path-hidden tail; empty when the API printed nothing.
   * @example api.outputTailNow() // => 'listening on 4100'
   */
  outputTailNow(): string {
    // Mask, hide paths and drop the inspector banner over everything captured, and only then cut: a bound inside a value or the banner would leave a suffix the mask can no longer recognize.
    const raw = this.launched.output()
    // The banner goes before paths are hidden: hiding rewrites its https:// pointer line, which the filter would then no longer recognize.
    const whole = hidePrivatePaths(
      withoutInspectorBanner(
        this.input.maskText ? this.input.maskText(raw) : raw,
      ),
      this.input.workspace,
      homedir(),
    )
    if (whole.length <= PROCESS_OUTPUT_EVENT_LIMIT_CHARS) return whole
    const cut = whole.slice(-PROCESS_OUTPUT_EVENT_LIMIT_CHARS)
    // The cut began inside a line unless it began right after a line break; that partial line is dropped.
    if (whole[whole.length - PROCESS_OUTPUT_EVENT_LIMIT_CHARS - 1] === '\n')
      return cut
    const firstBreak = cut.indexOf('\n')
    return firstBreak === -1 ? cut : cut.slice(firstBreak + 1)
  }

  /**
   * Words the process's exit as `SERVER_EXITED` with its masked last output.
   * @returns The typed error.
   * @example throw await api.exitError()
   */
  async exitError(): Promise<StudyError> {
    const fact = await this.whenExited()
    return serverExitedError(fact, fact.outputTail, this.input.workspace)
  }

  /**
   * Kill-first (E-4): SIGKILL to the whole group so a paused or in-flight handler never resumes, then waits until the group is observed gone.
   * The browser run calls it before any resume or detach when a pause is held or a request is in flight. Idempotent.
   * @returns How the process ended.
   * @throws When the group outlives the stop deadline.
   * @example await api.killIfPaused() // => { exitCode: null, signal: 'SIGKILL', outputTail: '' }
   */
  async killIfPaused(): Promise<OwnedApiServerExit> {
    this.killedFirst = true
    // A group that already ended may belong to another process now, so it is not signalled again.
    if (!this.isGroupGone()) {
      const verdict = await this.confirmGroup()
      // A gone or replaced group is not signalled; an unconfirmed one fails the kill.
      if (verdict === 'unverifiable')
        throw new Error(
          'Owned API server process group could not be confirmed as the launched one, so it was not signalled.',
        )
      if (verdict === 'launched') this.signal(this.processGroup, 'SIGKILL')
    }
    await waitUntil(
      () => this.isGroupGone(),
      'owned API server process group exit',
      NODE_SERVER_STOP_DEADLINE_MS,
      undefined,
      NODE_SERVER_GROUP_EXIT_POLL_MS,
    )
    // The group is gone, so the normal close only settles the output and the journal.
    return this.close()
  }

  /**
   * Normal stop: the node-server run's graceful end (debugger detach, SIGTERM, then SIGKILL after its bound), resolved when the group is gone. Idempotent.
   * @param detachDebugger - Ends the run's debugger session for this process; skipped when absent.
   * @param options - The stop's clock and bounds ({@link NodeServerCloseOptions}).
   * @returns How the process ended.
   * @throws When the group outlives the stop deadline.
   * @example await api.close(() => session.detach())
   */
  close(
    detachDebugger?: () => Promise<void>,
    options: NodeServerCloseOptions = {},
  ): Promise<OwnedApiServerExit> {
    beginReleaseOfOwnedDevelopmentPort(this.claim)
    const attempt = (this.closing ??= (async () => {
      await this.launched.close(detachDebugger, {
        ...options,
        // Every signal, the first included, is preceded by the identity check.
        retried: true,
        confirmGroup: () => this.confirmGroup(),
        // Every signal first checks that the group still exists: once it is gone its id may belong to another group.
        signalGroup: (group, signal) => {
          if (!this.isGroupGone())
            (options.signalGroup ?? this.signal)(group, signal)
        },
        isGroupGone: () => this.isGroupGone(),
      })
      releaseOwnedDevelopmentPort(this.claim)
      this.input.record('api-server.ended', {
        pid: this.pid,
        killedFirst: this.killedFirst,
      })
      return this.whenExited()
    })())
    // A failed close may be retried by a later call.
    attempt.catch(() => {
      if (this.closing === attempt) this.closing = undefined
    })
    return attempt
  }
}
