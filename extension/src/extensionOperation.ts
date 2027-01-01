import type { ProtocolMapping } from 'devtools-protocol/types/protocol-mapping'

import type {
  ResolvedExtensionClick,
  ResolvedExtensionOperation,
} from './chromeExtensionContracts'
import type { ExtensionPauseState } from './chromeExtensionDebugger'
import {
  OperationRefusal,
  prepareOperation,
  type PreparedOperation,
} from './configuredOperations'
import { StudyError } from './errors'
import type { PageSize } from './runtimeSupport/utils/pageMetricsOf'
import { throughOpenShadowRoots } from './utils/queryExtensionSurface'

/** What an operation needs of the extension's surface; the executor's own session, deadlines and pause state. */
type ExtensionOperationSurface = {
  /** Sends one command to the surface under the executor's step rules. */
  send(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>>
  /** The one origin the surface may be at. */
  origin: string
  /** Whether selectors also look into open shadow roots, where a content script draws its own controls. */
  allowShadowDom: boolean
  pauseState: Pick<ExtensionPauseState, 'isPaused' | 'isExtensionPaused'>
  /** The size of the run's page; absent for a popup. */
  pageSize: PageSize | undefined
  /** Throws when the action's run is no longer current. */
  assertCurrent(): void
  sleep(delayMs: number): Promise<void>
}

/** The refusals of an operation that sent nothing: the run stays ready, and the declared action is the one to correct. */
export const REFUSED_OPERATION_CODES = [
  'INPUT_NOT_ACCEPTED',
  'OPTION_NOT_AVAILABLE',
  'CONTROL_KIND_NOT_SUPPORTED',
  'SECRET_INPUT_FROM_CHAT',
  'SECRET_INPUT_VISIBLE',
] as const satisfies readonly OperationRefusal['code'][]

/**
 * Tells the actions the page run's engine performs from the pointer clicks and reloads the executor performs itself.
 * @param click - A resolved action.
 * @returns `true` for `text`, `choose` and `press`.
 * @example isExtensionOperation({ index: 1, title: 'Save', kind: 'press', key: 'Enter', inputs: [] }) // => true
 */
export function isExtensionOperation(
  click: ResolvedExtensionClick,
): click is ResolvedExtensionOperation {
  return ['text', 'choose', 'press'].includes(click.kind)
}

/**
 * Resolves a `text`, `choose` or `press` action against the extension's surface with the page run's own engine, so both runs drive a control by the same rules.
 * Called by the extension's action executor for each such action; the returned operation is sent once.
 * @param click - The action.
 * @param surface - How to reach the surface.
 * @returns The prepared operation.
 * @throws {@link OperationRefusal} as {@link prepareOperation} documents; {@link operationFailureOf} words it for the extension run.
 * @example const prepared = await prepareExtensionOperation(click, surface)
 */
export async function prepareExtensionOperation(
  click: ResolvedExtensionOperation,
  surface: ExtensionOperationSurface,
): Promise<PreparedOperation> {
  const request = <Method extends keyof ProtocolMapping.Commands>(
    method: Method,
    params: ProtocolMapping.Commands[Method]['paramsType'][0],
  ): Promise<ProtocolMapping.Commands[Method]['returnType']> => {
    const declared: Record<string, unknown> = { ...params }
    // The protocol binds the answer to its method; the extension's connection carries the same protocol untyped.
    return surface.send(
      method,
      surface.allowShadowDom
        ? throughOpenShadowRoots(method, declared)
        : declared,
    )
  }
  const { inputs: _inputs, dialog: _dialog, index, ...operation } = click
  return prepareOperation(
    {
      pageCdp: async () => ({ request }),
      origins: () => [surface.origin],
      assertCurrent: () => surface.assertCurrent(),
      // An extension's page is entered once, before its first action.
      millisecondsSinceNavigation: () => Number.POSITIVE_INFINITY,
      sleep: (delayMs) => surface.sleep(delayMs),
      // A pause of the extension's own server holds no input of the page back.
      isPagePaused: () =>
        surface.pauseState.isExtensionPaused?.() ??
        surface.pauseState.isPaused(),
      isHeld: () => surface.pauseState.isPaused(),
      lastResumeAtMs: () => Number.NEGATIVE_INFINITY,
      pagePauseCount: () => 0,
      ...(surface.pageSize && { pageSize: surface.pageSize }),
      readClickPoint: () =>
        Promise.reject(new Error('A pointer click is the executor’s own.')),
    },
    { index, total: index, operation },
  )
}

/** Tells whether the engine refused a text because its field takes a secret, also when the field became one only as it got the focus. Called by the action executor. @example isSecretInputRefusal(refusal) // => true for a password field */
export function isSecretInputRefusal(error: unknown): boolean {
  return (
    error instanceof OperationRefusal && error.code.startsWith('SECRET_INPUT')
  )
}

/**
 * Turns the engine's refusal into the extension run's error: a refusal that sent nothing keeps its code and leaves the run ready, any later one is a partial action.
 * Called by the extension's action executor; any other error passes unchanged and is classified as every step's is.
 * @param error - What the engine threw.
 * @param title - The action's title.
 * @returns The error to throw.
 * @example operationFailureOf(refusal, 'Pick a color').code // => 'OPTION_NOT_AVAILABLE'
 */
export function operationFailureOf(error: unknown, title: string): unknown {
  if (!(error instanceof OperationRefusal)) return error
  const { code, operationIndex, sent, reason } = error
  // The declaration names its actions `clicks`.
  const path = error.path?.replace(/^operations/, 'clicks')
  const details = {
    clickIndex: operationIndex,
    ...(path === undefined ? {} : { path }),
    sent,
    ...(reason === undefined ? {} : { reason }),
  }
  const isUntouched = sent === 'not-sent' && error.sideEffects === 'none'
  const refusedCode = REFUSED_OPERATION_CODES.find((known) => known === code)
  // A secret is never typed from the chat; the page run's way out (the learner's masked box) does not exist here.
  const message =
    code === 'SECRET_INPUT_FROM_CHAT'
      ? `Operation ${operationIndex} (${title}) was not sent: its control reads as a secret (a password or a one-time code), and Codebook types no secret that comes from the chat into an extension.`
      : error.message
  if (isUntouched && refusedCode !== undefined)
    return new StudyError(
      refusedCode,
      message,
      message,
      `Nothing was sent and the run is still ready. Correct ${path === undefined ? 'the action' : `configuration.${path}`} and start one new run; a declared action cannot be changed in this one. Side effects: none.`,
      undefined,
      details,
    )
  return new StudyError(
    isUntouched ? 'RUNTIME_FAILED' : 'INPUT_PARTIAL',
    message,
    message,
    undefined,
    undefined,
    details,
  )
}
