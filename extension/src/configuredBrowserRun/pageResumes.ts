import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import { REPOSITORY_ADAPTER_PAUSE_LIMIT_MS } from '../constants'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import type { ServerStopPlace } from '../utils/configuredBrowserRunHelpers'
import {
  pagePauseUnderResumeText,
  type PagePauseUnderResume,
} from '../utils/pagePauseUnderResumeText'
import { thrownMessage } from '../utils/thrownMessage'
import { withFinalPeriod } from '../utils/withFinalPeriod'

import type { PageResumesHost } from './pageResumesHost'

/**
 * Lets the page go on from the breakpoint of a server stop, and knows until when such a pause is the run's own to end.
 *
 * {@link ConfiguredBrowserRun} calls it once a pause was found to be the page's hit of that breakpoint ({@link PagePauses}), and asks it about every page pause it reads and in every text of a deadline. It writes no field of the run.
 *
 * @example
 * private readonly pageResumes = new PageResumes(createPageResumesHost(this))
 */
export class PageResumes {
  /** The resumes of a page pause at a server stop's breakpoint the run itself has under way, oldest first, each by the declared server stop its `stopped` named: one more for each `continue` the run sends, one fewer once the debugger answered that request or the request failed ({@link resumeServerBreakpointInBrowser}, {@link pageResumeEnded}). While one is under way a page pause read meanwhile is taken as the run's own, whichever of the two channels was read first, and is not bounded as a pause nobody owns ({@link ownPagePauseUnderResume}). A resume of the page does not end one: the debugger pauses the page at the first position of the module for itself and resumes it before the pause at the breakpoint, so the page's next resume need not be the one the run asked for. */
  private readonly pageResumesUnderWay: ServerStopPlace[] = []
  /** The last resume of a page pause at a server stop's breakpoint that the debugger answered, with the run clock at that answer: the page's own events can be read after the answer, so a page pause in the stub of that stop's module that is read within the debugger's bound of the answer is still taken as that resume's ({@link answeredResumeOfOpenPause}). */
  private answeredPageResume?: { stop: ServerStopPlace; answeredAtMs: number }

  constructor(private readonly host: PageResumesHost) {}

  /**
   * Resumes a browser pause at a server stop's breakpoint ({@link PagePauses.serverStopOfBrowserPause}), for {@link ConfiguredBrowserRun.resumesServerStopHitInPage}: the run sends the `continue` itself and reserves it, so {@link ConfiguredBrowserRun.onRequest} does not take it for a manual resume, and journals `dap.server-breakpoint-browser-resume-requested` when it sends the request and `dap.server-breakpoint-browser-stop-resumed` once the adapter answered it: a request the adapter refuses or never answers leaves no entry that says resumed. The runtime pause it ends is retired by {@link ConfiguredBrowserRun.onCdpResumed} like a pause the debugger made for itself.
   * @param session - The browser session that is paused.
   * @param body - The `stopped` event's body; its thread is resumed.
   * @param stop - The server stop whose breakpoint the page paused at.
   * @throws When the adapter refuses the `continue` or does not answer it within the bound: the failure that names the page's pause, the declared stop and what the request failed with ({@link pageResumeFailure}); {@link ConfiguredBrowserRun.track} then ends the run with that reason.
   * @example
   * ```ts
   * this.track(this.pageResumes.resumeServerBreakpointInBrowser(session, body, stop))
   * ```
   */
  async resumeServerBreakpointInBrowser(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
    stop: ServerStopPlace,
  ): Promise<void> {
    this.host.participants.browser.expectedResumeRequests++
    // The run's own resume of a server stop's page pause: the stop the adapter reports next for this session is the run's.
    codebookStopLedger.openWindow([session.id])
    // From here on the page's pause is the run's own to resume, also when its runtime event is read only later.
    this.pageResumesUnderWay.push(stop)
    this.ownPagePauseUnderResume()
    const detail = {
      participant: 'browser',
      threadId: body.threadId,
      hitBreakpointIds: body.hitBreakpointIds,
      declared: this.host.stopBinding.declaredAt(stop),
      inputDispatched: this.host.operation?.inputDispatched ?? false,
    }
    // The journal says what happened: the request now, the resume only once the adapter answered it.
    this.host.evidence.record(
      'dap.server-breakpoint-browser-resume-requested',
      detail,
    )
    try {
      await awaitResponse(
        session.customRequest('continue', { threadId: body.threadId }),
        'browser resume of a server stop breakpoint',
        this.host.abort.signal,
      )
    } catch (error) {
      throw this.pageResumeFailure(stop, error)
    }
    // The debugger answered: the request is no longer under way, whatever resumes of the page were read meanwhile; a pause of the page that is read only now is still this resume's for the debugger's bound.
    this.pageResumeEnded(stop)
    this.answeredPageResume = { stop, answeredAtMs: performance.now() }
    this.host.evidence.record(
      'dap.server-breakpoint-browser-stop-resumed',
      detail,
    )
  }

  /**
   * Takes one resume of the run's own off those under way ({@link pageResumesUnderWay}); called by {@link resumeServerBreakpointInBrowser} once the debugger answered its request and by {@link pageResumeFailure} when the request failed.
   * @param stop - The declared server stop of the request that ended; the oldest resume under way for that stop is taken.
   * @example
   * ```ts
   * this.pageResumeEnded(stop) // 2 resumes under way become 1
   * ```
   */
  private pageResumeEnded(stop: ServerStopPlace): void {
    const ended = this.pageResumesUnderWay.indexOf(stop)
    if (ended >= 0) this.pageResumesUnderWay.splice(ended, 1)
  }

  /**
   * Words the failure of the run's own resume of a page pause at a server stop's breakpoint, for {@link resumeServerBreakpointInBrowser} when the debugger refused its request or did not answer it within the bound: the debugger's bare text ("Thread is not paused") says neither what was paused nor that the stop's declaration is not the reason.
   * The request is no longer under way afterwards ({@link pageResumeEnded}).
   * @param stop - The declared server stop whose breakpoint the page paused at.
   * @param error - What the request failed with.
   * @returns `error` itself for a cancelled run, otherwise the error that names the page's pause, the declared stop and the failure in quotation marks ({@link ConfiguredBrowserRun.pagePauseUnderResumeText}); {@link ConfiguredBrowserRun.track} ends the run with it.
   * @example
   * ```ts
   * throw this.pageResumeFailure(stop, new Error('Thread is not paused')) // 'The page paused at …, at the breakpoint of declared server stop app/actions.ts:27, …. Codebook asked the debugger to resume the page, and the request failed: "Thread is not paused". Keep the declaration and start a new run.'
   * ```
   */
  private pageResumeFailure(stop: ServerStopPlace, error: unknown): unknown {
    const pause = this.pagePauseOf(stop)
    this.pageResumeEnded(stop)
    if (this.host.abort.signal.aborted) return error
    return new Error(
      pagePauseUnderResumeText(pause, { failure: thrownMessage(error) }),
    )
  }

  /**
   * Takes the page pause the run itself is resuming out of the bounds of a pause nobody owns and marks it with the declared server stop of that resume ({@link stopOfPageResume}); called by {@link resumeServerBreakpointInBrowser} when it sends that resume and by {@link ConfiguredBrowserRun.onCdpPaused} for a page pause read while a resume has no answer yet, or in that stop's stub shortly after the debugger answered one. Such a pause can also be the one the debugger makes for itself at the module's first position before the pause at the breakpoint; it resumes that one within milliseconds, and the mark goes with the pause.
   * In a run without browser stops such a pause runs against the short bound of an unowned page pause, and in a run with browser stops a held pause that is resumed late is taken for a competing resume. Neither holds for a pause the run resumes itself: it is bounded by the request the run sent (the adapter's answer within the active bound) and by the action's own deadline, and either end names the pause and what became of the resume ({@link pageResumeFailure}, {@link withPagePauseUnderResume}).
   * It reads only the run's resumes and the page's open pause, never which participant paused, so {@link ConfiguredBrowserRun.onCdpPaused} asks it after a server pause as well, and a server pause never makes a waiting page pause the run's own: a resume marks every open page pause when it is sent, a page pause read while one has no answer is marked when it is read, and the bound of an answered resume only runs out, so a page pause that was not taken when it was read is taken later only by a resume the run sends then. The one thing a call after another pause can change is which of two declared stops an already taken pause is kept for (the oldest resume still without an answer).
   * @example
   * ```ts
   * this.ownPagePauseUnderResume() // clears the 250 ms timer of the page pause the run is resuming
   * ```
   */
  ownPagePauseUnderResume(): void {
    const stop = this.stopOfPageResume(),
      transient = this.host.transientBrowserPause,
      held = this.host.participants.browser.unannouncedPause
    if (!stop) return
    // The timed pause of a run without browser stops loses its timer; either pause keeps the stop it was taken for.
    if (transient) {
      clearTimeout(transient.timer)
      transient.resumedByRun = stop
    }
    if (held) held.resumedByRun = stop
  }

  /** Gives {@link ownPagePauseUnderResume} the declared server stop whose resume the page's open pause belongs to: the oldest resume without an answer, otherwise the one the debugger just answered when that pause lies in its stub ({@link answeredResumeOfOpenPause}); `undefined` when the pause is nobody's. @example this.stopOfPageResume() // the server stop declared at app/actions.ts:27 */
  private stopOfPageResume(): ServerStopPlace | undefined {
    return this.pageResumesUnderWay[0] ?? this.answeredResumeOfOpenPause()
  }

  /**
   * Finds the answered resume the page's open pause belongs to, for {@link stopOfPageResume}: the debugger's answer can be read before the page's own events (240 ms before them in a native run), so a pause that is read after the answer is not known as the run's own by a request under way. Within the debugger's bound of the answer, a pause in the stub of that stop's module is taken as the one the debugger answered for: when the debugger resumes it, as it does, it is retired like every pause; when the page never reports that resume, the run ends naming the pause and saying that the debugger answered ({@link openPageResume}).
   * @returns The declared server stop of the last answered resume, when it was answered at most {@link REPOSITORY_ADAPTER_PAUSE_LIMIT_MS} ago and the page's open pause lies in the page's stub of that stop's module ({@link ConfiguredBrowserRun.isPageCopyOfStopModule}); `undefined` otherwise, also for a pause in any other script.
   * @example
   * ```ts
   * this.answeredResumeOfOpenPause() // the stop declared at app/actions.ts:27 for a pause in (app-pages-browser)/./app/actions.ts read 240 ms after the debugger's answer
   * ```
   */
  private answeredResumeOfOpenPause(): ServerStopPlace | undefined {
    const answered = this.recentlyAnsweredPageResume(),
      open = this.host.openPagePause()
    if (!answered || !open) return undefined
    return this.host.isPageCopyOfStopModule(
      this.host.pageScriptUrlOf(open.event),
      answered,
    )
      ? answered
      : undefined
  }

  /** Gives {@link answeredResumeOfOpenPause} the declared server stop of the last resume the debugger answered, while that answer is no older than the debugger's bound for a pause of its own; `undefined` afterwards and before any answer. @example this.recentlyAnsweredPageResume() // undefined 3,001 ms after the answer */
  private recentlyAnsweredPageResume(): ServerStopPlace | undefined {
    const answered = this.answeredPageResume
    return answered &&
      performance.now() - answered.answeredAtMs <=
        REPOSITORY_ADAPTER_PAUSE_LIMIT_MS
      ? answered.stop
      : undefined
  }

  /**
   * Describes the page pause the run itself is resuming for a failure text, for {@link pageResumeFailure} and {@link withPagePauseUnderResume}.
   * The pause is the one {@link ownPagePauseUnderResume} took out of the bounds of a pause nobody owns: the timed page pause of a run without browser stops, or the held one marked as resumed by the run. Neither exists while only the debugger's `stopped` was read, and for a pause from before the action.
   * @param stop - The declared server stop whose breakpoint the page paused at.
   * @returns The declared stop as the failures name it ({@link StopBinding.declaredAt}) and the place of the page's pause ({@link ConfiguredBrowserRun.placeOf}), `undefined` while that pause was not read.
   * @example
   * ```ts
   * this.pagePauseOf(stop) // { declared: 'app/actions.ts:27', place: 'webpack-internal:///(app-pages-browser)/./app/actions.ts 11:116' }
   * ```
   */
  private pagePauseOf(stop: ServerStopPlace): PagePauseUnderResume {
    const taken = this.pagePauseTakenUnderResume()
    return {
      declared: this.host.stopBinding.declaredAt(stop),
      place: taken && this.host.placeOf('browser', taken.event),
    }
  }

  /** Gives {@link pagePauseOf} and {@link openPageResume} the page pause that is open and that {@link ownPagePauseUnderResume} took for a resume of the run's own, with the declared server stop it marked: the held one of a run that declares a browser stop, or the timed one of a run that declares none; `undefined` when no such pause is open, also while the page's own pause was not read. @example this.pagePauseTakenUnderResume()?.resumedByRun // the server stop declared at app/actions.ts:27 */
  private pagePauseTakenUnderResume():
    | { event: Protocol.Debugger.PausedEvent; resumedByRun: ServerStopPlace }
    | undefined {
    const taken = this.host.openPagePause()
    if (!taken?.resumedByRun) return undefined
    return { event: taken.event, resumedByRun: taken.resumedByRun }
  }

  /**
   * Tells the deadline texts whether the page stands paused under a resume of the run's own, and what became of that resume; {@link withPagePauseUnderResume}, {@link StopBinding.notHitFirstStopReason} and {@link StopBinding.unreachedNextStopReason} ask it when their deadline expires.
   * @returns
   * - The declared server stop of the oldest request without an answer, as `unanswered`
   * - Otherwise, while a page pause the run took as its own is still open: its declared server stop, as `answered` (the debugger answered every request, and the page reported no resume of that pause)
   * - `undefined` otherwise
   * @example
   * ```ts
   * this.openPageResume() // { stop, outcome: 'unanswered' } while the debugger has not answered the run's continue
   * ```
   */
  openPageResume():
    { stop: ServerStopPlace; outcome: 'unanswered' | 'answered' } | undefined {
    const unanswered = this.pageResumesUnderWay[0]
    if (unanswered) return { stop: unanswered, outcome: 'unanswered' }
    const answeredFor = this.pagePauseTakenUnderResume()?.resumedByRun
    return answeredFor && { stop: answeredFor, outcome: 'answered' }
  }

  /**
   * Adds to an expired deadline's text the page pause the run itself is still resuming, for {@link ConfiguredBrowserRun.expiredDeadlineText}: once the run sent its resume nothing else names that pause, and a deadline that expires while the debugger has not answered would read as if a declared stop's line had not run.
   * @param text - The deadline's text so far.
   * @returns The text itself while the page does not stand paused under a resume of the run's own ({@link openPageResume}); otherwise the text, a period, and the sentences of {@link ConfiguredBrowserRun.pagePauseUnderResumeText}, which say that the request has no answer, or that the debugger answered it and the page reported no resume.
   * @example
   * ```ts
   * this.withPagePauseUnderResume('Repository input reached no verified pause') // '… pause. The page paused at …, at the breakpoint of declared server stop app/actions.ts:27, …. Codebook asked the debugger to resume the page and got no answer, so the page stayed paused. Keep the declaration and start a new run.'
   * ```
   */
  withPagePauseUnderResume(text: string): string {
    const open = this.openPageResume()
    if (!open) return text
    const pause = this.pagePauseOf(open.stop)
    return `${withFinalPeriod(text)} ${pagePauseUnderResumeText(pause, open.outcome)}`
  }
}
