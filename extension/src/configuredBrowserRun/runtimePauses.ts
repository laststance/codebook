import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import {
  ACTIVE_TIMEOUT_MS,
  MILLISECONDS_PER_SECOND,
  RUNTIME_WORD_WAIT_DESCRIPTION,
  SERVER_RENDER_CLASSIFICATION_MS,
  SERVER_RENDER_PAUSE_POLL_MS,
} from '../constants'
import type { Participant } from '../domainTypes'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import type { RuntimePausesHost } from './runtimePausesHost'

/** A `stopped` of the debugger behind which the runtime has not said yet where it stands. */
type UnheardStop = { name: Participant; sinceMs: number }

/** What becomes of a pause that the debugger announced: the runtime says that it stands there, the debugger says that it goes on, or nobody says anything in time. */
type PauseNews = 'standing' | 'gone-on' | 'unheard'

/** Who stands and who can say where, by participant. */
const SPEAKERS: Readonly<Record<Participant, [stands: string, says: string]>> =
  {
    browser: ['the page', 'the browser'],
    server: ['the server', "the server's runtime"],
  }

/** Says that the debugger announced a pause of which the runtime said nothing. Called by {@link RuntimePauses}. @example unheardTextOf('browser', 20_000) // => 'The debugger announced a pause of the page, but the browser did not say within 20 s where the page stands, …' */
const unheardTextOf = (name: Participant, waitedMs: number): string => {
  const [stands, says] = SPEAKERS[name]
  return `The debugger announced a pause of ${stands}, but ${says} did not say within ${Math.round(waitedMs / MILLISECONDS_PER_SECOND)} s where ${stands} stands, so nobody can tell whose pause it is. A very busy computer can be the cause: start one new run once it is less busy.`
}

/**
 * Knows at which pause each runtime stands by its own word, and waits for that word behind a `stopped` of the debugger.
 *
 * Why it exists: debugger and runtime tell of one pause on two channels. They lie milliseconds apart, and on a busy computer seconds: in VS Code the page's own word came 1.6 s after the `stopped`, and once not within 4.8 s (2027-01-01). A `stopped` can be a declared stop, or the run's own hold at the first line of a file, which names no breakpoint of the editor; only the runtime says which. So no time that passes decides whose pause it is: taken for a declared stop too early, a hold ends the whole run.
 * Created by {@link ConfiguredBrowserRun}, which tells it each pause and resume; asked wherever a `stopped` is judged before it is accepted.
 * @example
 * if (!(await runtimePauses.isStanding(session, 'browser'))) return // the debugger let the page go on meanwhile
 */
export class RuntimePauses {
  private readonly standing = new Map<
    Participant,
    Protocol.Debugger.PausedEvent
  >()
  private readonly unheard = new Set<UnheardStop>()

  constructor(private readonly host: RuntimePausesHost) {}

  /** Notes the pause a runtime reports. Called by {@link ConfiguredBrowserRun.onCdpPaused}, whatever becomes of it there. @example runtimePauses.note('browser', event) */
  note(name: Participant, event: Protocol.Debugger.PausedEvent): void {
    this.standing.set(name, event)
  }

  /** Forgets the pause of a runtime: it went on, or the run told it to, whose next `stopped` is then about another pause. @example runtimePauses.end('browser') */
  end(name: Participant): void {
    this.standing.delete(name)
  }

  /**
   * Gives the pause that a `stopped` of a runtime can be about.
   * @returns `undefined` while the runtime has reported none, while the one it reported goes on already, and for one that the debugger makes for itself and goes on from without a word.
   * @example runtimePauses.at('browser') // => undefined while the page stands at the first line of Next's own client/index.js
   */
  at(name: Participant): Protocol.Debugger.PausedEvent | undefined {
    const event = this.standing.get(name)
    return event &&
      !this.host.isGoingOn(name) &&
      !this.host.isDebuggersOwnPause(name, event)
      ? event
      : undefined
  }

  /**
   * Waits until the runtime says at which pause it stands, before a `stopped` is judged ({@link newsOf}).
   * Called by {@link ConfiguredBrowserRun} for a `stopped` of the page and of the server, and by {@link PagePauses} for one whose place nobody could tell.
   * @param session - The session that sent the `stopped`.
   * @param name - The participant of that session.
   * @param continuedBefore - How many `continued` the session had sent as the `stopped` came; the debugger sends one for each resume, on the channel and in the order of its `stopped`, so one more ends this pause.
   * @returns `true` once the runtime stands there; `false` when there is nothing left to judge: the debugger announced that it goes on, or the run ends.
   * @example if (!(await runtimePauses.isStanding(session, 'server'))) return
   */
  async isStanding(
    session: vscode.DebugSession,
    name: Participant,
    continuedBefore = this.host.continuedCount(session),
  ): Promise<boolean> {
    const news = await this.newsOf(session, name, () => {
      // A pause that is over is nobody's, also when the runtime tells of it only now.
      if (this.host.continuedCount(session) !== continuedBefore)
        return 'gone-on'
      return this.at(name) ? 'standing' : undefined
    })
    return news === 'standing'
  }

  /**
   * Waits for what becomes of a pause that the debugger announced. The wait ends by what happens, not by a time: one that nothing ends within {@link ACTIVE_TIMEOUT_MS}, as long as the run waits for a stop, ends the run with {@link unheardTextOf}.
   * Called by {@link isStanding}, and by {@link PauseBinding.isToBeBound} for a stop that the run has accepted already.
   * @param session - The session that sent the `stopped`.
   * @param name - The participant of that session.
   * @param look - Tells what is known now; `undefined` while nothing is.
   * @returns The news; `undefined` once the run ends, be it by this wait.
   * @example await runtimePauses.newsOf(session, 'browser', () => (isSeen() ? 'standing' : undefined)) // => 'standing'
   */
  async newsOf(
    session: vscode.DebugSession,
    name: Participant,
    look: () => PauseNews | undefined,
  ): Promise<PauseNews | undefined> {
    const { host } = this
    const stop: UnheardStop = { name, sinceMs: performance.now() }
    const waitedMs = (): number => performance.now() - stop.sinceMs
    let isTimeOver = false
    const endBound = host.startBound(ACTIVE_TIMEOUT_MS, () => {
      isTimeOver = true
    })
    this.unheard.add(stop)
    try {
      const news = await waitUntil(
        () => look() ?? (isTimeOver ? 'unheard' : undefined),
        RUNTIME_WORD_WAIT_DESCRIPTION,
        // The bound above ends the wait.
        Infinity,
        host.abort.signal,
        SERVER_RENDER_PAUSE_POLL_MS,
      )
      // What came as usual is in the journal as the pause itself.
      if (news !== 'standing' || waitedMs() > SERVER_RENDER_CLASSIFICATION_MS)
        host.evidence.record('dap.stop-waited-for-pause', {
          participant: name,
          sessionId: session.id,
          waitedMs: Math.round(waitedMs()),
          outcome: news,
        })
      if (news !== 'unheard') return news
      host.fail(unheardTextOf(name, ACTIVE_TIMEOUT_MS))
      return undefined
    } catch (error) {
      if (host.abort.signal.aborted) return undefined
      throw error
    } finally {
      endBound()
      this.unheard.delete(stop)
    }
  }

  /**
   * Gives the true end of a run whose time is over while a program stands at a pause that it can neither show nor leave.
   * Called by {@link ConfiguredBrowserRun.expireProgressDeadline}, before it looks for stops that were missed.
   * @returns The sentences; `undefined` while no `stopped` waits for the runtime's word, or only for the moment that the two channels lie apart at any time.
   * @example runtimePauses.unheardText() // => 'The debugger announced a pause of the page, but the browser did not say within 20 s where the page stands, …'
   */
  unheardText(): string | undefined {
    const nowMs = performance.now()
    const stop = [...this.unheard].find(
      ({ sinceMs }) => nowMs - sinceMs > SERVER_RENDER_CLASSIFICATION_MS,
    )
    return stop && unheardTextOf(stop.name, nowMs - stop.sinceMs)
  }
}
