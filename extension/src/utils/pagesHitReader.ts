import type { Protocol } from 'devtools-protocol'

import type { CdpScriptId } from '../domainTypes'

import type { OutstandingPageRequest } from './pagesRequestPathOf'
import type { PagesStackFrame } from './pagesStackFramesOf'

/** Next's `pages-manifest.json`: a route (`/products/[id]`) to its compiled page (`pages/products/[id].js`). */
export type PagesManifest = Readonly<Record<string, string>>

/**
 * What the Pages verdict reads from the run, as an interface the run implements and a test scripts.
 *
 * Why it exists: the verdict ({@link pagesDataFunctionHitVerdictOf}) decides from facts, and every fact that is not in the `Debugger.paused` event comes through here, so the verdict does no I/O and `configuredBrowserRun.ts` only wires these members to the debugger channel, the manifest file and the browser participant. Each member that reads may reject; the verdict treats a rejection as a failed read.
 */
export interface PagesHitReader {
  /** The address of a script by id, from the run's `Debugger.scriptParsed` events; `undefined` for a script no event announced. js-debug's proxy forwards synchronous frames with an empty `url`, so this resolves them. */
  scriptUrlOf(scriptId: CdpScriptId): string | undefined
  /** The addresses of the modules that frames stand in, as webpack writes them (`(pages-dir-node)/./pages/index.tsx`), in the order of the frames. A script of webpack's is one module; one of Turbopack's holds many, so there the frame's place tells. */
  moduleUrlsOf(frames: readonly PagesStackFrame[]): Promise<readonly string[]>
  /** The source text of a script (`Debugger.getScriptSource`). The run reads the renderer's text once and keeps it, so this answers from that copy; `undefined` when it could not be read. */
  scriptSourceOf(scriptId: CdpScriptId): Promise<string | undefined>
  /** `Debugger.evaluateOnCallFrame` through the proxy, exactly as asked. */
  evaluateOnCallFrame(
    request: Protocol.Debugger.EvaluateOnCallFrameRequest,
  ): Promise<Protocol.Debugger.EvaluateOnCallFrameResponse>
  /** `Debugger.getStackTrace` through the proxy, for an async chain that continues in a stack trace id. */
  getStackTrace(
    stackTraceId: Protocol.Runtime.StackTraceId,
  ): Promise<Protocol.Runtime.StackTrace>
  /** The id of the debugger this run's pauses come from. The run does not know it (`undefined`) and no verdict step reads it: a stack trace id the debugger cannot resolve, another debugger's included, is fetched and ends the chain as `fetch-failed` ({@link readPagesAsyncChain}). */
  readonly ownDebuggerId: string | undefined
  /** `pages-manifest.json` of the development build; `undefined` when it could not be read. */
  pagesManifest(): Promise<PagesManifest | undefined>
  /** The application's own page requests (the main frame's document and Next's data requests to the run's application origin) that the browser participant has sent and not yet received an answer for, at this moment. */
  outstandingRequests(): readonly OutstandingPageRequest[]
}
