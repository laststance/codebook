export type WebviewFocusReceipt = {
  type: 'codebook-focus-receipt'
  phase: 'prepared' | 'focused'
  requestId: string
  epoch: string
  focused: boolean
  /** The document's height in CSS pixels, which tells an editor area that shrank under it, as when the bottom panel opened. */
  height: number
  /** How high the editor's window is, which tells an editor area that grew with it: a page in a frame of another process reads the window's own height too (measured in Chrome 159). */
  windowHeight: number
}

/** Confirms native focus in owned Application/Context documents without issuing delayed focus effects; HTML generators pass their API. @example installWebviewFocus(api) */
export function installWebviewFocus(api: {
  postMessage(message: WebviewFocusReceipt): unknown
}): void {
  const epoch = crypto.randomUUID()
  /** The right to take the focus once, given to one request until a time. */
  type FocusAuthority = { requestId: string; expiresAt: number }
  let prepared: FocusAuthority | undefined
  let committed: FocusAuthority | undefined
  let reportedFocus = false
  const receipt = (phase: WebviewFocusReceipt['phase'], requestId: string) =>
    api.postMessage({
      type: 'codebook-focus-receipt',
      phase,
      requestId,
      epoch,
      focused: document.visibilityState === 'visible' && document.hasFocus(),
      height: window.innerHeight,
      windowHeight: window.outerHeight,
    })
  const observe = (): void => {
    if (!committed || Date.now() >= committed.expiresAt) {
      committed = undefined
      return
    }
    if (document.visibilityState !== 'visible') {
      if (reportedFocus) receipt('focused', committed.requestId)
      committed = undefined
      return
    }
    // Native activation may reach the inner document later; report its observation without issuing another focus effect.
    const focused = document.hasFocus()
    if (focused !== reportedFocus) {
      reportedFocus = focused
      receipt('focused', committed.requestId)
    }
  }
  window.addEventListener('focus', observe)
  // Learner departure revokes queued focus authority locally before a delayed host cancel can arrive.
  window.addEventListener('blur', () => {
    // A frame of this page that takes the keyboard blurs the window too, and is no departure: the document still has the focus.
    if (!document.hasFocus()) prepared = undefined
    observe()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      observe()
      prepared = undefined
    }
  })
  /** One focus request of the host, with the fields its phase reads. */
  type FocusRequest = { requestId: string; fields: Record<string, unknown> }
  /** Reads the fields of a host message; one of another shape has none. @example fieldsOf('ready').type // => undefined */
  const fieldsOf = (message: unknown): Record<string, unknown> =>
    typeof message === 'object' && message !== null ? { ...message } : {}
  /** Says whether an authority that ends at this time holds now; a hidden document never takes the focus. @example holdsUntil(Date.now() - 1) // => false */
  const holdsUntil = (expiresAt: unknown): expiresAt is number =>
    typeof expiresAt === 'number' &&
    Number.isFinite(expiresAt) &&
    Date.now() < expiresAt &&
    document.visibilityState === 'visible'
  /** Takes an authority back from the request it was given to; any other request keeps its own. @example prepared = withdrawnFrom(prepared, requestId) */
  const withdrawnFrom = (
    authority: FocusAuthority | undefined,
    requestId: string,
  ): FocusAuthority | undefined =>
    authority?.requestId === requestId ? undefined : authority
  /** Prepares the focus for a request: read-only, and it supersedes any earlier document-local authority. @example prepare({ requestId, fields: { expiresAt } }) */
  const prepare = ({ requestId, fields }: FocusRequest): void => {
    if (!holdsUntil(fields.expiresAt)) return
    prepared = { requestId, expiresAt: fields.expiresAt }
    committed = undefined
    receipt('prepared', requestId)
  }
  /** Commits the prepared focus of a request, which is spent also when its time has passed. @example commit({ requestId, fields: { epoch } }) */
  const commit = ({ requestId }: FocusRequest): void => {
    if (prepared?.requestId !== requestId) return
    const authority = prepared
    prepared = undefined
    if (!holdsUntil(authority.expiresAt)) return
    // Only native reveal owns focus; an unfocused renderer cannot know whether a queued request outlived learner departure.
    committed = authority
    reportedFocus = false
    observe()
  }
  /** Takes back what a request prepared or committed. @example cancel({ requestId, fields: { epoch } }) */
  const cancel = ({ requestId }: FocusRequest): void => {
    prepared = withdrawnFrom(prepared, requestId)
    committed = withdrawnFrom(committed, requestId)
  }
  /** Limits a phase to requests that name this document: one meant for an earlier document does nothing. @example forThisDocument(commit)({ requestId, fields: { epoch: 'an earlier one' } }) */
  const forThisDocument =
    (phase: (request: FocusRequest) => void) =>
    (request: FocusRequest): void => {
      if (request.fields.epoch === epoch) phase(request)
    }
  const phases = new Map<unknown, (request: FocusRequest) => void>([
    // Inspection reports this document without replacing any prepared or committed focus authority.
    ['inspect', ({ requestId }): unknown => receipt('prepared', requestId)],
    ['cancel', forThisDocument(cancel)],
    ['prepare', prepare],
    ['commit', forThisDocument(commit)],
  ])
  window.addEventListener('message', (event) => {
    const fields = fieldsOf(event.data)
    const { type, requestId, phase } = fields
    if (type !== 'codebook-focus' || typeof requestId !== 'string') return
    phases.get(phase)?.({ requestId, fields })
  })
}
