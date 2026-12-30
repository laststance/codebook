import { Session } from 'node:inspector'
import { isMainThread } from 'node:worker_threads'

import type { CdpSessionId } from '../domainTypes'

/** What Node tells an inspector session of the main thread when a worker thread has started. */
type AttachedWorker = {
  params: { sessionId: CdpSessionId; waitingForDebugger: boolean }
}

/** The one message a held worker thread waits for. */
const START_MESSAGE = JSON.stringify({
  id: 1,
  method: 'Runtime.runIfWaitingForDebugger',
})

/**
 * Lets every worker thread of a debugged process run as it does without a debugger.
 *
 * Why it exists: `--inspect-brk` holds each worker thread before its first line as well, and the editor's debugger, which attaches to the main thread alone, never lets one go. A server whose logger or image work runs in a worker thread then never answered.
 * When it runs: once, in the main thread, before the application's code. From then on Node tells this process's own inspector session of each worker thread, one that another worker thread started included, and the answer lets it go.
 * What calls it: the baseline switch (`baselineTierOff.ts`), which every Node launch under `--inspect-brk` requires first. In a worker thread, which takes the preload over, it does nothing.
 *
 * A stop in a worker thread's code still does not pause; its session is closed at once.
 * @example letWorkerThreadsStart()
 */
export function letWorkerThreadsStart(): void {
  if (!isMainThread) return
  const session = new Session()
  // An application that forbids the inspector (`--permission`) keeps what Node does by itself.
  try {
    session.connect()
  } catch {
    return
  }
  const ignoreAnswer = (): void => undefined
  session.on(
    'NodeWorker.attachedToWorker',
    ({ params: { sessionId, waitingForDebugger } }: AttachedWorker) => {
      // Another debugger holds the thread by itself and is still at work in it: Node crashes when the thread starts meanwhile.
      if (waitingForDebugger) return
      session.post(
        'NodeWorker.sendMessageToWorker',
        { sessionId, message: START_MESSAGE },
        ignoreAnswer,
      )
      session.post('NodeWorker.detach', { sessionId }, ignoreAnswer)
    },
  )
  session.post(
    'NodeWorker.enable',
    // The option holds the threads by itself; asking for it here would hold those of a program that sets their options.
    { waitForDebuggerOnStart: false },
    ignoreAnswer,
  )
}
