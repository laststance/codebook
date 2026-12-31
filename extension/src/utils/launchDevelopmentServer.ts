import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

import {
  EXTENSION_BUILD_TREE_POLL_MS,
  GUARDED_VISIT_API,
  HTTP_REDIRECT_STATUS_END,
  HTTP_REDIRECT_STATUS_MIN,
  HTTP_SUCCESS_STATUS_MIN,
  REPOSITORY_APPLICATION_EXIT_TIMEOUT_MS,
  REPOSITORY_APPLICATION_LOG_LIMIT_BYTES,
  DEVELOPMENT_SERVER_MESSAGE_QUEUE_LIMIT,
  REPOSITORY_SETUP_TIMEOUT_MS,
  SERVER_OUTPUT_DRAIN_MS,
  SERVER_REQUEST_CEILING_MS,
} from '../constants'
import { repositoryEntryPathSchema } from '../repositoryConfigSchemas'
import type { Cdp } from '../runtimeSupport/cdp'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { isEndpointClosed } from '../runtimeSupport/utils/isEndpointClosed'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { askOwnedPage } from './askOwnedPage'
import { createOutputRedactor } from './createOutputRedactor'
import {
  describeNextEntryResponse,
  type NextEntryResponse,
} from './describeNextEntryResponse'
import {
  buildDevelopmentServerEnvironment,
  nextOutputHandling,
} from './developmentServerEnvironment'
import { followOwnRedirects } from './followOwnRedirects'
import { isProcessGroupGone } from './isProcessGroupGone'
import { keepUtf8Tail } from './keepUtf8Tail'
import {
  identitySecretOf,
  nextLaunchArguments,
  type NextLaunchOptions,
} from './nextLaunchArguments'
import { noteNextCacheFolder } from './noteNextCacheFolder'
import {
  beginReleaseOfOwnedDevelopmentPort,
  claimOwnedDevelopmentPort,
  releaseOwnedDevelopmentPort,
} from './ownedDevelopmentPorts'
import { withNodeFirst } from './pathWithNodeFirst'
import {
  readinessOutcomeOfError,
  type ReadinessObserver,
} from './readinessEntryRecord'
import { readNodeInspectorEndpoint } from './readNodeInspectorEndpoint'
import { sendGroupSignal } from './sendGroupSignal'
import { verifyCustomHtmlEntry } from './verifyCustomHtmlEntry'
import { verifyNodeTestInspectorOwnership } from './verifyNodeTestInspectorOwnership'
import {
  readInspectorThreadIdentity,
  verifyServerInspectorOwnership,
} from './verifyServerInspectorOwnership'
import { watchBuildTree } from './watchBuildTree'

/** What differs between the development servers one launch serves: the process to run, and how its messages and output are handled. Next uses none of it; the Vite launcher uses all of it. */
export type DevelopmentLaunchSpec = {
  /** The Node arguments: the entry module path first. */
  arguments: string[]
  /** The complete environment of the process. */
  environment: NodeJS.ProcessEnv
  /** Opens a Node IPC channel beside stdout and stderr. */
  ipc?: boolean
  /** Masks values the process was given or loaded before the published text leaves this module. */
  mask?: (text: string) => string
  /** How many characters the longest masked value has (read at call time): output of that length stays unpublished until a value split over chunks can be matched whole. Required with `mask`. */
  maskHoldback?: () => number
  /** Tells a message of the process's own protocol from anything project code sends over the same channel; other messages are dropped. */
  acceptMessage?: (message: unknown) => boolean
  /** Names the server in timeout and exit sentences: `owned <name> listener`. */
  name?: string
  /** Says from the raw output that the server listens, for a server whose origin line is not always printed (react-scripts prints it only after a compile with no warnings). The origin is then the declared port on loopback. */
  isListening?: (rawOutput: string) => boolean
  /** Runs once the owned process group is gone, for cleanup of files the server leaves behind. A stop that failed before that runs it too, and the repeated stop runs it again; after a run that succeeded behind the group's end it is never called again. */
  afterClose?: () => Promise<void>
  /** When true (standalone Vite `appType: "custom"`), readiness requires HTTP 200 non-empty `text/html` without redirects at `entryPath`. */
  requireHtmlEntry?: () => boolean
}

/** Words an entry page that the application did not answer with a page; a redirect also names the run that can show it. Called by {@link launchDevelopmentServer}. @example entryNotServedText(404) // => 'Selected application page failed or redirected: 404. Select the actual entry path and prerequisites.' */
function entryNotServedText(status: number): string {
  const text = `Selected application page failed or redirected: ${status}. Select the actual entry path and prerequisites.`
  const isRedirect =
    status >= HTTP_REDIRECT_STATUS_MIN && status < HTTP_REDIRECT_STATUS_END
  return isRedirect
    ? `${text} When the question is what a visitor gets who is sent away from this page, start at the page they land on and open this address as the first operation (kind "open", API ${GUARDED_VISIT_API}; codebook://help/repository-browser/operationsSeveralPages).`
    : text
}

/** Tells whether an HTTP status is a success (2xx), as `Response.ok` does. @example isSuccessStatus(204) // true */
function isSuccessStatus(status: number): boolean {
  return status >= HTTP_SUCCESS_STATUS_MIN && status < HTTP_REDIRECT_STATUS_MIN
}

/**
 * Gives the time bound of a readiness request: the run's hold-aware one when the observer carries it, else the fixed one. Both lie past the run's own limits, which end the wait first and say what it was for.
 * Called by `ready`, `readyEntry` and the root request for the signal they send.
 * @param observer - The run's record of the request, if any.
 * @returns The signal that aborts the request.
 * @example requestTimeoutOf(undefined).aborted // => false
 */
function requestTimeoutOf(
  observer: ReadinessObserver | undefined,
): AbortSignal {
  return (
    observer?.requestTimeout?.signal ??
    AbortSignal.timeout(SERVER_REQUEST_CEILING_MS)
  )
}

/**
 * Sends the readiness request of a Next or standalone custom Vite run and tells the run's record about it: the send, then the HTTP status or the status-free way it ended.
 *
 * Why it exists: the request runs the entry page's server or custom middleware code once before any stop is armed (a data function, server components, or custom Vite server middleware), so the run keeps a record of it that opens at the send. Called by `ready` and `readyEntry` for the request they send.
 * @param observer - The run's record; absent for ordinary SPA/MPA Vite runs, which send the same request unrecorded.
 * @param signal - The run's stop, part of the request.
 * @param send - Sends the request.
 * @returns The response, unchanged.
 * @throws What the request rejected with, after the record closed `timeout`, `aborted` or `connection-lost`.
 * @example await observedReadinessRequest(observer, signal, () => askOwnedPage('http://127.0.0.1:3000/', signal))
 */
async function observedReadinessRequest(
  observer: ReadinessObserver | undefined,
  signal: AbortSignal,
  send: () => Promise<Response>,
): Promise<Response> {
  // Abort before opening the readiness record so a pre-send cancellation never fabricates a transmitted request.
  signal.throwIfAborted()
  observer?.sent()
  try {
    const response = await send()
    observer?.closed({ status: response.status })
    return response
  } catch (error) {
    observer?.closed({ outcome: readinessOutcomeOfError(error, signal) })
    throw error
  }
}

/**
 * Watches the process group of a server from its start on, so that its end is seen whoever caused it.
 *
 * Why it exists: the system gives the number of a group that is gone to another program, and a server can end long before it is stopped, or be stopped twice. Once the group was seen gone, nothing asks or signals its number again ({@link watchBuildTree}).
 * Called by {@link launchDevelopmentServer} right after the spawn.
 * @param child - The server's process, the leader of its group.
 * @returns The watch; `undefined` when no process was started.
 * @example watchServerGroup(child)?.isTreeGone() // => false while the server runs
 */
function watchServerGroup(
  child: ChildProcess,
): ReturnType<typeof watchBuildTree> | undefined {
  const processGroup = child.pid
  if (processGroup === undefined) return undefined
  return watchBuildTree({
    hasLeaderExited: () => child.exitCode !== null || child.signalCode !== null,
    probe: () => isProcessGroupGone(processGroup),
    deliver: (signal) => sendGroupSignal(processGroup, signal),
    pollMs: EXTENSION_BUILD_TREE_POLL_MS,
  })
}

/** Acquires one owned process group synchronously for {@link ConfiguredBrowserRun}, exposing cancellable readiness and bounded shutdown. @param inspectServer - Whether the server's inspector is waited for: the launch's own arguments open it ({@link NEXT_DEBUG_IMPORT_URL} for Next). @param port - The project's own port ({@link readDeclaredDevelopmentPort}); required, so no caller can skip the lookup and the app is never started on another port. @param nextExecutable - The verified `dist/bin/next` the launch runs ({@link ResolvedNextPackage.nextExecutable}); defaults to the one under `target`'s own `node_modules`, today's launch. @param outputMask - For the Next server only (no `spec`): masks values the shared redactor leaves in the output it journals and quotes, such as cookie and query values ({@link maskNextServerOutput}); a Next run passes it for a workspace with a Pages folder. @param nextOptions - For the Next server only: {@link NextLaunchOptions}, such as the library run's `--require` preload. @example const app = launchDevelopmentServer(target, node, record, false, 3165); await app.ready(signal) */
export function launchDevelopmentServer(
  target: string,
  node: string,
  record: (type: string, detail?: unknown) => unknown,
  inspectServer: boolean,
  port: number,
  spec?: DevelopmentLaunchSpec,
  outputMask?: (text: string) => string,
  nextExecutable: string = join(target, 'node_modules/next/dist/bin/next'),
  nextOptions: NextLaunchOptions = {},
) {
  // A run that declares `reverseProxy` hands the server its identity secret through the environment only.
  const identitySecret = identitySecretOf(nextOptions)
  const environment =
    spec?.environment ??
    buildDevelopmentServerEnvironment(process.env, identitySecret)
  const arguments_ =
    spec?.arguments ?? nextLaunchArguments(nextExecutable, port, nextOptions)
  // A launcher's own mask wins; the Next server takes the caller's output mask, extended with the identity secret.
  const nextOutput = nextOutputHandling(outputMask, identitySecret)
  const mask = spec?.mask ?? nextOutput.mask
  const serverName = spec?.name ?? 'Next'
  // Looked at before the start: only a folder that this server made is taken away after its end.
  const afterClose = spec ? spec.afterClose : noteNextCacheFolder(target)
  const child = spawn(node, arguments_, {
    cwd: target,
    env: withNodeFirst(environment, node),
    detached: true,
    stdio: spec?.ipc
      ? ['ignore', 'pipe', 'pipe', 'ipc']
      : ['ignore', 'pipe', 'pipe'],
  })
  const { stdout, stderr } = child
  if (!stdout || !stderr)
    throw new Error('The owned server has no output pipes')
  const serverGroup = watchServerGroup(child)
  // Messages the process sends over the IPC channel wait here until a caller asks for the next one.
  const messages: unknown[] = []
  // Project code may call `process.send` too: only protocol messages are kept, and no more than the queue limit.
  child.on('message', (message) => {
    if (spec?.acceptMessage && !spec.acceptMessage(message)) return
    if (messages.length < DEVELOPMENT_SERVER_MESSAGE_QUEUE_LIMIT)
      messages.push(message)
  })
  // The raw tail serves origin detection only and is never published; `publishedLog` is its redacted counterpart, the one the journal and failure messages carry.
  let log = Buffer.alloc(0),
    printedBytes = 0,
    publishedLog = '',
    pendingLog = '',
    inspectorLog = Buffer.alloc(0),
    inspectorCandidate: string | undefined,
    inspectorError: Error | undefined
  let error: Error | undefined,
    origin: string | undefined,
    closing: Promise<void> | undefined
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
    child.once('error', (cause) => {
      error = cause
      resolve()
    })
  })
  const receive = (chunk: Buffer): void => {
    printedBytes += chunk.length
    log = Buffer.concat([log, chunk]).subarray(
      -REPOSITORY_APPLICATION_LOG_LIMIT_BYTES,
    )
  }
  // Output is masked by value before any cut: `publishedLog` holds only settled text that is already masked, `pendingLog` the newest output that is not yet, because a known value may still continue in the next chunk.
  // The settled text is cut back to its byte limit only once it has doubled, so a chatty server pays no copy of the whole tail per chunk.
  const publish = (text: string): void => {
    if (!text) return
    if (!mask) {
      publishedLog += text
    } else {
      // Masking the whole pending text matches every value inside it; its last characters stay pending so a value that crosses this chunk's end is matched with the next chunk.
      const masked = mask(pendingLog + text)
      const holdback = Math.max(
        0,
        (spec?.maskHoldback?.() ?? nextOutput.holdbackCharacters) - 1,
      )
      const settledEnd = Math.max(0, masked.length - holdback)
      publishedLog += masked.slice(0, settledEnd)
      pendingLog = masked.slice(settledEnd)
    }
    if (publishedLog.length > 2 * REPOSITORY_APPLICATION_LOG_LIMIT_BYTES)
      publishedLog = keepUtf8Tail(
        publishedLog,
        REPOSITORY_APPLICATION_LOG_LIMIT_BYTES,
      )
  }
  // The whole tail is masked again at each read: a value the launcher reported after some output was already settled (its env values arrive on the IPC channel, output on a pipe, in no fixed order) is then masked in the journal and the refusals too.
  const publishedTail = (): string =>
    keepUtf8Tail(
      mask ? mask(publishedLog + pendingLog) : publishedLog + pendingLog,
      REPOSITORY_APPLICATION_LOG_LIMIT_BYTES,
    )
  // Each channel is redacted statefully, so a credential the server prints across chunks is masked before it is kept for publication.
  // A channel's held text is flushed once: at its stream's end, or when the closed journal is written first (the process can exit before its streams end).
  const flushes: (() => void)[] = []
  for (const stream of [stdout, stderr]) {
    const decoder = new StringDecoder('utf8')
    const redactor = createOutputRedactor()
    let flushed = false
    const flush = (): void => {
      if (flushed) return
      flushed = true
      publish(redactor.write(decoder.end()) + redactor.end())
    }
    stream.on('data', (chunk: Buffer) => {
      receive(chunk)
      publish(redactor.write(decoder.write(chunk)))
    })
    stream.on('end', flush)
    flushes.push(flush)
  }
  /**
   * Keeps the inspector endpoint the server's own output names; the port is the server's choice, so it is known from there alone.
   * Called with each part of the server's error output.
   * @param endpoint - What {@link readNodeInspectorEndpoint} read from the output so far.
   * @throws When the output names another endpoint than before.
   * @example acquireInspectorEndpoint('ws://127.0.0.1:9229/3f9a')
   */
  const acquireInspectorEndpoint = (endpoint: string | undefined): void => {
    if (endpoint && inspectorCandidate && endpoint !== inspectorCandidate)
      throw new Error('Server inspector endpoint changed during acquisition')
    inspectorCandidate ??= endpoint
  }
  stderr.on('data', (chunk: Buffer) => {
    // A launcher Codebook wrote says its inspector's address itself ({@link declareInspector}): a child of the app can print a line like Node's too.
    if (!inspectServer || spec || inspectorError) return
    inspectorLog = Buffer.concat([inspectorLog, chunk]).subarray(
      -REPOSITORY_APPLICATION_LOG_LIMIT_BYTES,
    )
    try {
      acquireInspectorEndpoint(
        readNodeInspectorEndpoint(inspectorLog.toString('utf8')),
      )
    } catch (cause) {
      inspectorError = cause instanceof Error ? cause : new Error(String(cause))
    }
  })
  // A launcher with an IPC channel learns its port from the config it resolves, so it claims the port later ({@link declarePort}).
  let declaredPort: number | undefined = spec?.ipc ? undefined : port
  let claim = spec?.ipc ? undefined : claimOwnedDevelopmentPort(port)
  /** Says how the process ended, with the last of what it printed; nothing while it runs. Any end counts: Next ends with code 0, too, when a package that it needs is missing. */
  const endingOfProcess = (): Error | undefined => {
    if (error) return error
    // A signal kill leaves exitCode null, so the signal is the exit evidence
    if (child.exitCode !== null)
      return new Error(
        `Application exited: ${child.exitCode}: ${publishedTail()}`,
      )
    if (child.signalCode !== null)
      return new Error(
        `Application exited: signal ${child.signalCode}: ${publishedTail()}`,
      )
    return undefined
  }
  /**
   * Throws the launcher error, or the process's own exit (by code or by signal, e.g. an OOM kill) with its output tail; returns while it runs.
   *
   * Called by {@link waitForListener} on each poll and by the app's `assertRunning`, so a signal-killed child (`exitCode` null, `signalCode` set) is reported at once.
   * @throws The launcher error, `Application exited: <code>: <tail>` or `Application exited: signal <name>: <tail>`.
   * @example throwWhenExited() // returns while the process runs
   */
  const throwWhenExited = (): void => {
    const ending = endingOfProcess()
    if (ending) throw ending
  }
  /**
   * Waits for the owned listener on the declared port and keeps its origin; the first step of every readiness check (`ready`, `readyEntry`).
   * @param signal - Ends the wait when the run is cancelled.
   * @returns The origin `http://127.0.0.1:<port>`.
   * @throws When no port was declared, the process exits first (the message carries the masked output tail) or the wait times out.
   */
  const waitForListener = async (signal: AbortSignal): Promise<string> => {
    if (declaredPort === undefined)
      throw new Error('The launcher declared no port')
    const listening = await waitUntil(
      () => {
        throwWhenExited()
        // A launcher with an IPC channel reports its verified listening port before `ready` is called, so its origin never depends on printed URLs (a project's logLevel can silence them).
        if (spec?.ipc) return `http://127.0.0.1:${declaredPort}`
        // A launcher that knows its own listening evidence says so; the origin is still the declared port.
        if (spec?.isListening?.(log.toString('utf8')))
          return `http://127.0.0.1:${declaredPort}`
        // Next says `Local: http://localhost:<port>` once it listens. Process chunks may split a port; only a received delimiter proves its complete value. Only that line with the declared port counts: the project's own settings may print the same address earlier, and another local URL (an API, a proxy) is not the app's origin (F552).
        if (
          new RegExp(`Local:\\s+http://localhost:${declaredPort}(?=\\D)`).test(
            log.toString('utf8'),
          )
        )
          return `http://127.0.0.1:${declaredPort}`
        return undefined
      },
      `owned ${serverName} listener`,
      REPOSITORY_SETUP_TIMEOUT_MS,
      signal,
    )
    origin = listening
    return listening
  }
  /**
   * Asks the root page the way the root readiness check always has: redirects followed, the body discarded; for `ready` and for a redirected root in `confirmAppEntry`.
   * @param listening - The origin {@link waitForListener} returned.
   * @param signal - Ends the request when the run is cancelled.
   * @param observer - The run's readiness record, for its time bound.
   * @param declaredOrigin - The origin a `reverseProxy` run declared: redirects are then followed only on the dev server's own origin ({@link followOwnRedirects}), so no request leaves its loopback address.
   * @returns The final response.
   */
  const rootAnswer = async (
    listening: string,
    signal: AbortSignal,
    observer?: ReadinessObserver,
    declaredOrigin?: string,
  ): Promise<Response> => {
    const timeout = AbortSignal.any([signal, requestTimeoutOf(observer)])
    const ask = (url: string): Promise<Response> => askOwnedPage(url, timeout)
    const askElsewhere = (url: string): Promise<Response> =>
      fetch(url, { signal: timeout })
    const response = await followOwnRedirects(
      listening,
      declaredOrigin,
      ask,
      declaredOrigin === undefined
        ? (url) =>
            // The server may name itself `localhost`, and the page it leads to is compiled as well.
            new URL(url).host === `localhost:${declaredPort}`
              ? followOwnRedirects(url, undefined, ask, askElsewhere)
              : askElsewhere(url)
        : undefined,
    )
    await response.body?.cancel()
    return response
  }
  /**
   * Ends what is left of the server's process group: SIGTERM, then SIGKILL when it stays. A group that was seen gone gets nothing.
   * @throws When the group outlives both signals, or a signal cannot be delivered.
   */
  const endServerGroup = async (): Promise<void> => {
    if (!serverGroup || serverGroup.isTreeGone()) return
    // A group whose exited members macOS has not reaped yet still counts as there; the wait goes on instead of failing the release.
    serverGroup.signalTree('SIGTERM')
    const waitForExit = async (): Promise<void> => {
      await awaitResponse(
        exited,
        `owned ${serverName} exit`,
        undefined,
        REPOSITORY_APPLICATION_EXIT_TIMEOUT_MS,
      )
      await waitUntil(
        () => serverGroup.isTreeGone(),
        `owned ${serverName} process group exit`,
        REPOSITORY_APPLICATION_EXIT_TIMEOUT_MS,
      )
    }
    // A leader may exit before its workers; escalation must cover the entire owned group.
    try {
      await waitForExit()
    } catch {
      serverGroup.signalTree('SIGKILL')
      await waitForExit()
    }
  }
  // The steps of a stop that are done for good: what they looked after may belong to another program from then on, so a repeated stop leaves them out.
  const finishedSteps = new Set<'listener' | 'cleanup'>()
  /** Waits until nothing listens at the server's origin any more; once that was seen, a repeated stop does not ask again. */
  const awaitListenerExit = async (): Promise<void> => {
    if (!origin || finishedSteps.has('listener')) return
    await waitUntil(
      () => isEndpointClosed(origin!),
      `owned ${serverName} listener exit`,
      REPOSITORY_APPLICATION_EXIT_TIMEOUT_MS,
    )
    finishedSteps.add('listener')
  }
  /** Removes what the server left behind. A removal while the server may still write is repeated by the next stop, one after its end is not. */
  const cleanUpAfterServer = async (): Promise<void> => {
    if (finishedSteps.has('cleanup')) return
    const isServerGone = serverGroup?.isTreeGone() ?? true
    await afterClose?.()
    if (isServerGone) finishedSteps.add('cleanup')
  }
  record('application.acquired', {
    pid: child.pid,
    node,
    arguments: arguments_,
    cwd: target,
    secretEnvironmentInherited: false,
  })
  const handle = {
    pid: child.pid,
    isRunning: () =>
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null &&
      error === undefined &&
      closing === undefined,
    /**
     * Waits for the next message the process sent over its IPC channel, for the Vite launcher handshake.
     * @param timeoutMs - How long the message may take.
     * @param signal - Ends the wait when the run is cancelled.
     * @returns The message as the process sent it.
     * @throws When the process exits first (the message carries the redacted output tail) or the wait times out.
     */
    async nextMessage(
      timeoutMs: number,
      signal: AbortSignal,
    ): Promise<unknown> {
      return waitUntil(
        () => {
          if (messages.length) return { message: messages.shift() }
          if (error || child.exitCode !== null || child.signalCode !== null)
            throw (
              error ??
              new Error(
                `Application exited: ${child.exitCode ?? child.signalCode}: ${publishedTail()}`,
              )
            )
          return undefined
        },
        'a message of the owned launcher',
        timeoutMs,
        signal,
      ).then((received) => received.message)
    },
    /** Sends one message to the process over its IPC channel. @param onSent - Hears whether the message left this process, for a caller that waits for it. @example app.send({ type: 'vite-listen' }) */
    send(message: unknown, onSent?: (error: Error | null) => void): void {
      if (!child.connected) throw new Error('The launcher is not connected')
      child.send(message as never, onSent)
    },
    /** How the process ended, for a refusal that words an exit: both `null` while it runs. @example app.exitStatus() // => { exitCode: 1, signal: null } */
    exitStatus: () => ({ exitCode: child.exitCode, signal: child.signalCode }),
    /** The output tail a refusal may quote: redacted and masked. @example app.outputTail() */
    outputTail: publishedTail,
    /** How many bytes the process has printed so far, a place in its output that {@link judgeRawOutput} can start from. @example app.printedBytes() // => 1204 */
    printedBytes: () => printedBytes,
    /**
     * Lets a caller judge the raw (unmasked) output without ever receiving it: a value the run masks may sit inside a line the judgment needs (a masked `EXPO_PUBLIC_*` URL in the listening line).
     * @param judge - Reads the raw tail and returns its verdict; the verdict must not carry the raw text (a thrown refusal names the port, never the output).
     * @param fromByte - Leaves out what was printed before this many bytes ({@link printedBytes}); everything kept is read by default.
     * @returns What `judge` returned.
     * @example app.judgeRawOutput((raw) => raw.includes('ready'))
     */
    judgeRawOutput<Verdict>(
      judge: (rawOutput: string) => Verdict,
      fromByte = 0,
    ): Verdict {
      const firstKeptByte = printedBytes - log.length
      return judge(
        log.subarray(Math.max(0, fromByte - firstKeptByte)).toString('utf8'),
      )
    },
    /** Claims the port a launcher resolved, so no other run starts on it and the readiness check looks for it. @example app.declarePort(3010) */
    declarePort(resolved: number): void {
      declaredPort = resolved
      claim ??= claimOwnedDevelopmentPort(resolved)
    },
    /** Takes the address of the inspector that a launcher reported for its own process; the process behind it is verified before control as every other one ({@link verifyInspector}). @throws When it is no loopback endpoint. @example app.declareInspector('ws://127.0.0.1:43210/11111111-1111-4111-8111-111111111111') */
    declareInspector(endpoint: string): void {
      inspectorCandidate = readNodeInspectorEndpoint(
        `Debugger listening on ${endpoint}\n`,
      )
    },
    /** Checks the selected native inspector against this launch before granting server control. @example await app.verifyInspector(cdp, signal) */
    async verifyInspector(
      inspector: Pick<Cdp, 'request'>,
      signal: AbortSignal,
    ) {
      const assertRunning = (): void => {
        if (
          !inspectServer ||
          !child.pid ||
          closing ||
          child.exitCode !== null ||
          child.signalCode !== null ||
          error
        )
          throw new Error(
            'Owned server is unavailable for inspector verification',
          )
      }
      assertRunning()
      // A launcher Codebook wrote (Vite's) is the process itself: it carries no worker marker, unlike Next's server.
      if (spec) {
        const owner = await verifyNodeTestInspectorOwnership(
          inspector,
          target,
          child.pid!,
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
      return verifyServerInspectorOwnership(
        inspector,
        target,
        child.pid!,
        signal,
        assertRunning,
      )
    },
    /** Supplies only a candidate for native server attachment; process identity must be verified before runtime control. @example await app.inspectorEndpoint(signal) */
    async inspectorEndpoint(signal: AbortSignal): Promise<string> {
      if (!inspectServer)
        throw new Error(
          'Server inspection was not requested for this application',
        )
      return waitUntil(
        () => {
          if (
            closing ||
            child.exitCode !== null ||
            child.signalCode !== null ||
            error
          )
            throw (
              error ??
              new Error(
                'Application stopped before server inspector acquisition',
              )
            )
          if (inspectorError) throw inspectorError
          return inspectorCandidate
        },
        'owned application inspector announcement',
        REPOSITORY_SETUP_TIMEOUT_MS,
        signal,
      )
    },
    /**
     * Waits for the owned listener on the declared port without sending any request; the same idempotent wait `ready` starts with.
     *
     * Called by {@link ConfiguredBrowserRun} for a Next library run, so that the wait for the preload's `wrapped` lines starts once Next listens and not at spawn.
     * @param signal - Ends the wait when the run is cancelled.
     * @returns The origin `http://127.0.0.1:<port>`.
     * @throws `Application exited: <code>: <tail>` when the process exits first, or the wait times out.
     * @example await app.listening(signal) // => 'http://127.0.0.1:3000'
     */
    listening: (signal: AbortSignal): Promise<string> =>
      waitForListener(signal),
    /**
     * Throws the process's own failure when it already exited, and returns when it still runs.
     *
     * Called by the Next library route on each poll of its wrapped-line wait, so that an early exit is reported with its output tail instead of as a missing redirect.
     * @throws The launcher error, or `Application exited: <code>: <tail>`.
     * @example app.assertRunning() // returns while the process runs
     */
    assertRunning(): void {
      throwWhenExited()
    },
    /**
     * Says how the server ended by itself, with the last of what it printed.
     *
     * Why it exists: whoever talks with the server learns of its end by a closed connection, 5 to 51 ms before the process is gone (measured with Next 15.5.9 and 16.5.3), and what the server printed names the cause.
     * Called by {@link ConfiguredBrowserRun} when a request, the server's debugger or its channel failed.
     * @param limitMs - How long the end may take from now on.
     * @returns The launcher's error, or `Application exited: <code>: <tail>` for any code; nothing for a server that still runs then, or that Codebook ends itself.
     * @example await app.ownEnding(2_000) // => Error: Application exited: 1: ⨯ Failed to load next.config.js …
     */
    async ownEnding(limitMs: number): Promise<Error | undefined> {
      const isRunning = await awaitResponse(
        exited,
        `owned ${serverName} end`,
        undefined,
        limitMs,
      ).then(
        () => false,
        () => true,
      )
      if (isRunning || closing) return undefined
      await drainDevelopmentServerOutput(handle, SERVER_OUTPUT_DRAIN_MS)
      return endingOfProcess()
    },
    /** Waits for the listener on the declared port, then proves readiness through the configured entry page (the root page only when entryPath is "/"); called during preparation. @param entryPath - Configured first page; a non-root entry must answer 200 without a redirect. @param observer - A Next or standalone custom Vite run's record of its readiness request: told at the send and at the end ({@link ReadinessObserver}); absent for SPA/MPA Vite runs. @param declaredOrigin - The origin a `reverseProxy` run declared: a root redirect is followed by hand, only on the dev server's own origin, and a stop at this origin counts as an answer ({@link followOwnRedirects}). @example await app.ready(signal, '/login') */
    async ready(
      signal: AbortSignal,
      entryPath = '/',
      observer?: ReadinessObserver,
      declaredOrigin?: string,
    ) {
      repositoryEntryPathSchema.parse(entryPath)
      const listening = await waitForListener(signal)
      if (spec?.requireHtmlEntry?.()) {
        await verifyCustomHtmlEntry(
          listening,
          entryPath,
          AbortSignal.any([signal, requestTimeoutOf(observer)]),
          mask,
          (ask) => observedReadinessRequest(observer, signal, ask),
        )
      } else if (entryPath === '/') {
        // A selected non-root entry proves readiness itself; an application without a root page is still usable through it.
        const response = await observedReadinessRequest(observer, signal, () =>
          rootAnswer(listening, signal, observer, declaredOrigin),
        )
        if (!response.ok)
          throw new Error(
            `Application root failed: ${response.status}: ${publishedTail()}`,
          )
      } else {
        const entry = await observedReadinessRequest(observer, signal, () =>
          askOwnedPage(
            `${listening}${entryPath}`,
            AbortSignal.any([signal, requestTimeoutOf(observer)]),
          ),
        )
        await entry.body?.cancel()
        if (!entry.ok) throw new Error(entryNotServedText(entry.status))
      }
      record('application.ready', { pid: child.pid, origin: listening })
      return listening
    },
    /**
     * Waits for the listener, then asks the entry path once without following a redirect and describes the answer, for a Next run in a workspace with a Pages folder and for a version 3 Next run that declares `signInPaths`.
     *
     * Why it exists: a run in a workspace with a Pages folder decides from the route manifests whether the App or the Pages path serves the entry, so a 3xx or a 404 is kept as data for that decision ({@link resolveNextPagesEntry}) instead of failing here; and a version 3 run with `signInPaths` must tell a redirect to its sign-in page (Codebook's request carries no cookies) from any other answer, to refuse a fresh run with `SIGN_IN_REQUIRED` or warm the entry with the saved session. Only a redacted same-origin path, the declared sign-in path, or the fact of another origin is kept from a `Location` ({@link describeNextEntryResponse}); a cross-origin target is never fetched. Called by {@link ConfiguredBrowserRun} instead of `ready`: by its Pages-capable entry check (`readyPagesCapableEntry`) and by its sign-in aware check of an App-only workspace (`readyOperationsEntry`), each passing `signInPaths` for a version 3 run.
     * @param signal - Ends the wait and the request when the run is cancelled.
     * @param entryPath - The configured entry path.
     * @param signInPaths - The configuration's `signInPaths`, so a redirect to one of them is named in the answer.
     * @param observer - The run's record of its readiness request, told at the send and at the end ({@link ReadinessObserver}).
     * @param declaredOrigin - The origin a `reverseProxy` run declared, so a `Location` at it is read as the app's own origin ({@link describeNextEntryResponse}).
     * @returns The origin and the structured answer.
     * @throws What the listener wait throws (an exit before listening carries the masked output tail), and a failed request.
     * @example
     * await app.readyEntry(signal, '/shop') // => { origin: 'http://127.0.0.1:3000', entry: { status: 307, location: { sameOrigin: true, path: '/login' } } }
     */
    async readyEntry(
      signal: AbortSignal,
      entryPath: string,
      signInPaths?: readonly string[],
      observer?: ReadinessObserver,
      declaredOrigin?: string,
    ): Promise<{ origin: string; entry: NextEntryResponse }> {
      repositoryEntryPathSchema.parse(entryPath)
      const listening = await waitForListener(signal),
        requestUrl = `${listening}${entryPath}`
      const response = await observedReadinessRequest(observer, signal, () =>
        askOwnedPage(
          requestUrl,
          AbortSignal.any([signal, requestTimeoutOf(observer)]),
        ),
      )
      await response.body?.cancel()
      const entry = describeNextEntryResponse(
        response.status,
        response.headers.get('location'),
        requestUrl,
        listening,
        signInPaths,
        declaredOrigin,
      )
      // Only the status and the redacted target are journaled; the raw Location never leaves this method.
      record('application.entry-answered', {
        pid: child.pid,
        origin: listening,
        ...entry,
      })
      return { origin: listening, entry }
    },
    /**
     * Applies today's App readiness verdict (`ready`) to an answer `readyEntry` read, for a run whose entry the route manifests resolved as an App route: `/` follows its redirects and must answer ok; another entry must answer ok without a redirect.
     * @param signal - Ends a repeated root request when the run is cancelled.
     * @param entryPath - The configured entry path.
     * @param entry - The answer `readyEntry` read.
     * @param observer - The run's readiness record; only its hold-aware bound is used, so a preparation pause held in the follow-up request does not run out its time.
     * @param declaredOrigin - The origin a `reverseProxy` run declared; the repeated root request then follows redirects only on the dev server's own origin ({@link followOwnRedirects}).
     * @throws `Application root failed: <status>: <output>` or `Selected application page failed or redirected: <status>. …`, exactly as `ready` throws them.
     * @example
     * await app.confirmAppEntry(signal, '/', { status: 307, location: { sameOrigin: true, path: '/en' } }) // asks / again, following the redirect
     */
    async confirmAppEntry(
      signal: AbortSignal,
      entryPath: string,
      entry: NextEntryResponse,
      observer?: ReadinessObserver,
      declaredOrigin?: string,
    ): Promise<void> {
      if (origin === undefined)
        throw new Error('The owned listener was not awaited')
      if (entryPath === '/') {
        // The root check always followed redirects, so a redirected root is asked again that way.
        const status =
          entry.status >= HTTP_REDIRECT_STATUS_MIN &&
          entry.status < HTTP_REDIRECT_STATUS_END
            ? (await rootAnswer(origin, signal, observer, declaredOrigin))
                .status
            : entry.status
        if (!isSuccessStatus(status))
          throw new Error(
            `Application root failed: ${status}: ${publishedTail()}`,
          )
      } else if (!isSuccessStatus(entry.status))
        throw new Error(entryNotServedText(entry.status))
      record('application.ready', { pid: child.pid, origin })
    },
    /** Stops only the acquired process group and verifies its listener; cleanup calls this even after failed readiness. After a failure it can be called again and then repeats only the steps that failed: a group seen gone is never signalled again. @example await app.close() */
    async close(): Promise<void> {
      const stopAndRelease = async (): Promise<void> => {
        if (claim) beginReleaseOfOwnedDevelopmentPort(claim)
        await endServerGroup()
        await awaitListenerExit()
        if (claim) releaseOwnedDevelopmentPort(claim)
      }
      const attempt = (closing ??= (async () => {
        let failure: { cause: unknown } | undefined
        try {
          await stopAndRelease()
        } catch (cause) {
          failure = { cause }
        }
        // Transient files are removed whether or not the stop succeeded; an earlier failure wins over a cleanup failure.
        try {
          await cleanUpAfterServer()
        } catch (cause) {
          failure ??= { cause }
        }
        if (failure) throw failure.cause
        for (const flush of flushes) flush()
        record('application.closed', {
          pid: child.pid,
          origin,
          exitCode: child.exitCode,
          signal: child.signalCode,
          log: publishedTail(),
        })
      })())
      // Preserve successful release, while allowing a later stop to repeat the steps that failed.
      try {
        await attempt
      } catch (cause) {
        if (closing === attempt) closing = undefined
        throw cause
      }
    },
  }
  outputDrains.set(handle, (timeoutMs) => {
    const ended = [stdout, stderr].map(
      (stream) =>
        new Promise<void>((resolve) => {
          if (stream.readableEnded || stream.destroyed) resolve()
          else stream.once('close', () => resolve())
        }),
    )
    return Promise.race([
      Promise.all(ended).then(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ])
  })
  return handle
}

/** The waits for an owned server's output pipes to end, by handle. */
const outputDrains = new WeakMap<object, (timeoutMs: number) => Promise<void>>()

/**
 * Waits until the output pipes of an owned server ended (everything it printed is read), or the bound passes when a child that outlives it keeps a pipe open.
 *
 * Why it exists: the exit event can arrive before the last output does, and a refusal words an ending from that output. Called by the react-scripts launcher after it sees the process end. A handle this module did not create has nothing to wait for.
 * @param app - The server handle {@link launchDevelopmentServer} returned.
 * @param timeoutMs - The longest the wait takes.
 * @example await drainDevelopmentServerOutput(app, 500)
 */
export async function drainDevelopmentServerOutput(
  app: object,
  timeoutMs: number,
): Promise<void> {
  await outputDrains.get(app)?.(timeoutMs)
}
