import type {
  ExtensionContinueArguments,
  ExtensionPauseState,
  ExtensionPauseView,
} from './chromeExtensionDebugger'
import { EXTENSION_SERVER_CONTEXT } from './constants'
import type { DebugSessionId, DebugThreadId } from './domainTypes'

/** One open pause, mutable while its capture runs. */
export type ExtensionPause = Omit<ExtensionPauseView, 'continueArguments'> & {
  /** Set once a continue claimed the pause, so a second continue is stale. */
  resuming: boolean
  /** Settles when the capture ended, whatever its outcome. */
  captureDone: Promise<void>
}

/**
 * The pauses of one extension run keyed by session and thread, so several contexts can be paused at once and continuing one never invalidates another (ER16).
 * Created by the debugger of a chrome-extension run; read by the run resource (through the debugger) and by the action executor ({@link ExtensionPauseState}).
 *
 * @example
 * const set = new ExtensionPauseSet()
 * const pause = set.open({ sessionId: 's1', threadId: 1, ... })
 * set.find({ participant: 'extension', sessionId: 's1', threadId: 1, generation: pause.generation }) // => pause
 */
export class ExtensionPauseSet implements ExtensionPauseState {
  private readonly pauses = new Map<string, ExtensionPause>()
  /** Stops that a debugger still looks at: the thread stands already, and whose pause it is will be known in a moment. */
  private readonly arriving = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private counter = 0

  /**
   * Opens a pause and gives it the next generation.
   * @param input - The pause without its generation and bookkeeping.
   * @returns The stored pause.
   */
  open(
    input: Omit<ExtensionPause, 'generation' | 'resuming' | 'captureDone'> & {
      captureDone?: Promise<void>
    },
  ): ExtensionPause {
    const pause: ExtensionPause = {
      ...input,
      generation: ++this.counter,
      resuming: false,
      captureDone: input.captureDone ?? Promise.resolve(),
    }
    this.pauses.set(this.keyOf(pause.sessionId, pause.threadId), pause)
    this.notify()
    return pause
  }

  /**
   * Finds the pause that continue arguments name.
   * @param args - The arguments copied from the run resource.
   * @returns The pause, or `undefined` when the pause ended or a newer one replaced it (stale).
   */
  find(args: ExtensionContinueArguments): ExtensionPause | undefined {
    const pause = this.pauses.get(this.keyOf(args.sessionId, args.threadId))
    return pause?.generation === args.generation ? pause : undefined
  }

  /** Whether this very pause is still open, for capture checks. */
  isCurrent(pause: ExtensionPause): boolean {
    return (
      this.pauses.get(this.keyOf(pause.sessionId, pause.threadId)) === pause
    )
  }

  /**
   * Closes the pauses of a thread, or of every thread of the session, that ran on.
   * @param sessionId - The session whose threads ran on.
   * @param threadId - One thread, or `undefined` for every thread of the session.
   * @returns The pauses that ended.
   */
  close(sessionId: DebugSessionId, threadId?: DebugThreadId): ExtensionPause[] {
    const ended = [...this.pauses.values()].filter(
      (pause) =>
        pause.sessionId === sessionId &&
        (threadId === undefined || pause.threadId === threadId),
    )
    for (const pause of ended)
      this.pauses.delete(this.keyOf(pause.sessionId, pause.threadId))
    if (ended.length > 0) this.notify()
    return ended
  }

  /** Notes that a thread has stopped and that its debugger is still reading why, so nothing goes on as if it ran. @example set.noteArrival('server:7') */
  noteArrival(key: string): void {
    this.arriving.add(key)
    this.notify()
  }

  /** Notes that a stop was read: it is an open pause by now, or its thread runs on. @example set.settleArrival('server:7') */
  settleArrival(key: string): void {
    if (this.arriving.delete(key)) this.notify()
  }

  /**
   * Waits until no stop is still being read, so a click is refused only for a pause that stays.
   * @param signal - Ends the wait when the run ends.
   * @example await set.untilArrivalsAreRead(signal)
   */
  untilArrivalsAreRead(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted || this.arriving.size === 0) return resolve()
      const finish = (): void => {
        stopListening()
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const stopListening = this.onChange(() => {
        if (this.arriving.size === 0) finish()
      })
      signal.addEventListener('abort', finish, { once: true })
    })
  }

  /** Every open pause, oldest first. */
  list(): ExtensionPause[] {
    return [...this.pauses.values()]
  }

  /** Tells listeners a pause changed (a capture ended). */
  notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  isPaused(): boolean {
    return this.pauses.size > 0 || this.arriving.size > 0
  }

  /** @example set.noteArrival('server:7'); set.isOnlyArriving() // => true until it is a pause or runs on */
  isOnlyArriving(): boolean {
    return this.pauses.size === 0 && this.arriving.size > 0
  }

  /** Only the extension's own server tells its arrivals, so none of them is a pause of the extension. */
  isExtensionPaused(): boolean {
    return this.list().some(
      ({ context }) => context !== EXTENSION_SERVER_CONTEXT,
    )
  }

  hasDeclaredPause(): boolean {
    return this.list().some((pause) => pause.kind === 'declared')
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private keyOf(sessionId: DebugSessionId, threadId: DebugThreadId): string {
    return `${sessionId}:${threadId}`
  }
}

/**
 * Builds the run-resource view of a pause, with continue arguments for a declared one only.
 * @param pause - The stored pause.
 * @returns A plain copy that later changes of the pause never alter.
 * @example
 * viewOfPause(pause).continueArguments // => { participant: 'extension', sessionId: 's1', threadId: 1, generation: 3 }
 */
export function viewOfPause(pause: ExtensionPause): ExtensionPauseView {
  const { resuming: _resuming, captureDone: _captureDone, ...view } = pause
  return pause.kind === 'declared'
    ? {
        ...view,
        continueArguments: {
          participant: 'extension',
          sessionId: pause.sessionId,
          threadId: pause.threadId,
          generation: pause.generation,
        },
      }
    : view
}
