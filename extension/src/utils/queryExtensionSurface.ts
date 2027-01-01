/**
 * Self-contained in-page DOM query helpers for `content-script` surfaces that traverse both light DOM and open shadow roots (`attachShadow({ mode: 'open' })`, e.g. WXT `createShadowRootUi`).
 * Each helper composes serialized small functions so CDP `Runtime.evaluate` / `Runtime.callFunctionOn` payloads remain self-contained without duplicating traversal logic.
 */

/**
 * Collects every distinct element matching `selector` across `document` and all open shadow roots in breadth-first order.
 * Serialized into browser evaluation payloads; must remain self-contained.
 */
export function collectShadowMatches(selector: string): Element[] {
  const roots: (Document | ShadowRoot)[] = [document]
  const seenRoots = new Set<Document | ShadowRoot>(roots)
  const matches: Element[] = []
  const seenElements = new Set<Element>()
  for (let i = 0; i < roots.length; i += 1) {
    const root = roots[i]!
    for (const el of Array.from(root.querySelectorAll(selector))) {
      if (!seenElements.has(el)) {
        seenElements.add(el)
        matches.push(el)
      }
    }
    for (const node of Array.from(root.querySelectorAll('*'))) {
      const shadow = node.shadowRoot
      if (shadow && !seenRoots.has(shadow)) {
        seenRoots.add(shadow)
        roots.push(shadow)
      }
    }
  }
  return matches
}

/** Resolves the deepest hit element at `(cx, cy)` across open shadow roots. */
export function deepHitAtPoint(cx: number, cy: number): Element | null {
  let hit: Element | null = document.elementFromPoint(cx, cy)
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(cx, cy)
    if (!inner || inner === hit) break
    hit = inner
  }
  return hit
}

/** Resolves the deepest active element across open shadow roots. */
export function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement
  while (active?.shadowRoot?.activeElement) {
    const inner = active.shadowRoot.activeElement
    if (inner === active) break
    active = inner
  }
  return active
}

/**
 * Stands in for `document` where page code written for a plain page looks into open shadow roots too: its searches, its focused element and its hit test go through them, everything else is the document's own.
 * Serialized into browser evaluation payloads by {@link throughOpenShadowRoots}; must remain self-contained.
 */
function shadowPiercingDocument(
  collect: typeof collectShadowMatches,
  hitAtPoint: typeof deepHitAtPoint,
  activeElement: typeof deepActiveElement,
): Document {
  return new Proxy(document, {
    get: (target, name): unknown => {
      if (name === 'querySelectorAll') return collect
      if (name === 'elementFromPoint') return hitAtPoint
      if (name === 'activeElement') return activeElement()
      const value: unknown = Reflect.get(target, name)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * Rewrites a command that evaluates page code so the code's `document` looks into open shadow roots ({@link shadowPiercingDocument}); any other command stays as it is.
 * Called by {@link prepareExtensionOperation} on a `content-script` surface, where the extension draws its controls in a shadow root and the page run's engine searches the document alone.
 * @param method - The CDP method.
 * @param params - Its parameters.
 * @returns The parameters to send.
 * @example throughOpenShadowRoots('Runtime.evaluate', { expression: "document.querySelectorAll('#q').length" })
 */
export function throughOpenShadowRoots(
  method: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const piercing = `(${shadowPiercingDocument.toString()})(${collectShadowMatches.toString()}, ${deepHitAtPoint.toString()}, ${deepActiveElement.toString()})`
  if (method === 'Runtime.evaluate')
    return {
      ...params,
      expression: `((document) => (${String(params.expression)}))(${piercing})`,
    }
  if (method === 'Runtime.callFunctionOn')
    return {
      ...params,
      functionDeclaration: `function(...args) { return ((document) => (${String(params.functionDeclaration)}))(${piercing}).apply(this, args); }`,
    }
  return params
}

/** Checks whether a text control is connected, enabled, writable, and visible on screen. */
export function isEditableTextControlVisible(
  element: HTMLInputElement | HTMLTextAreaElement,
  rect: DOMRect,
): boolean {
  if (
    !element.isConnected ||
    element.disabled ||
    (typeof element.matches === 'function' && element.matches(':disabled')) ||
    element.readOnly
  )
    return false
  if (rect.width <= 0 || rect.height <= 0) return false
  const style = getComputedStyle(element)
  return (
    style.display !== 'none' &&
    style.visibility === 'visible' &&
    style.opacity !== '0'
  )
}

/** Validates whether an input or textarea is editable and unobscured at its centre (scrolling into view first so controls below the page's visible part stay reachable). */
export function checkEditableTextControl(
  element: HTMLInputElement | HTMLTextAreaElement,
  hitAtPoint: (cx: number, cy: number) => Element | null,
  isVisible: (
    el: HTMLInputElement | HTMLTextAreaElement,
    rect: DOMRect,
  ) => boolean,
): string | undefined {
  const allowed = new Set(['text', 'search', 'email', 'password', 'tel', 'url'])
  if (element instanceof HTMLInputElement && !allowed.has(element.type))
    return 'unsupported-input-type'
  element.scrollIntoView?.({
    block: 'center',
    inline: 'center',
    behavior: 'instant',
  })
  const rect = element.getBoundingClientRect()
  if (!isVisible(element, rect)) return 'input-not-editable'
  const hit = hitAtPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
  return hit === element || element.contains(hit) ? undefined : 'input-obscured'
}

/**
 * Builds a self-contained `Runtime.evaluate` expression (not a function declaration) that resolves a single unique element across light DOM and open shadow roots when `location.origin` matches `origins`.
 * Called by {@link ChromeExtensionActionExecutor} before clicking or typing into a `content-script` surface.
 * @param selector - Browser-native CSS selector.
 * @param origins - Allowed surface origins.
 * @returns JS expression evaluating to the matched `Element` (only when exactly one element matches) or `undefined`.
 * @example
 * const expression = buildSelectExtensionElementExpression('#save', ['http://127.0.0.1:41234'])
 * // Pass to CDP Runtime.evaluate({ expression, returnByValue: false }) -> RemoteObject (subtype 'node') or undefined
 */
export function buildSelectExtensionElementExpression(
  selector: string,
  origins: readonly string[],
): string {
  return `((selector, origins, collect) => { if (!origins.includes(location.origin)) return undefined; const matches = collect(selector); return matches.length === 1 ? matches[0] : undefined; })(${JSON.stringify(selector)}, ${JSON.stringify(origins)}, ${collectShadowMatches.toString()})`
}

/**
 * Builds a self-contained `Runtime.evaluate` expression (not a function declaration) reading `textContent` of a uniquely matched element across light DOM and open shadow roots.
 * Distinguishes `wrongOrigin`, `missing`, `ambiguous`, and unique `text`. Called by {@link ChromeExtensionObservation} for `observe: { kind: 'text' }`.
 * @param selector - Browser-native CSS selector.
 * @param origins - Allowed surface origins.
 * @returns JS expression returning a plain status object (`{ text }`, `{ missing: true }`, `{ ambiguous: true, count }`, or `{ wrongOrigin: true }`).
 * @example
 * const expression = buildReadExtensionTextExpression('#status', ['http://127.0.0.1:41234'])
 * // Pass to CDP Runtime.evaluate({ expression, returnByValue: true }) -> { result: { value: { text: 'Saved' } } }
 */
export function buildReadExtensionTextExpression(
  selector: string,
  origins: readonly string[],
): string {
  return `((selector, origins, collect) => { if (!origins.includes(location.origin)) return { wrongOrigin: true }; const matches = collect(selector); if (matches.length === 0) return { missing: true }; if (matches.length > 1) return { ambiguous: true, count: matches.length }; return { text: matches[0].textContent ?? '' }; })(${JSON.stringify(selector)}, ${JSON.stringify(origins)}, ${collectShadowMatches.toString()})`
}

/**
 * Builds a self-contained `Runtime.callFunctionOn` `functionDeclaration` inspecting a retained text control in light DOM or an open shadow root.
 * Called by {@link ChromeExtensionActionExecutor} during pre-typing and post-typing verification.
 * @returns Function declaration string accepting `{ selector, text, origins, phase }` and returning `{ ready: boolean, reason?: string, control?: ControlIdentity }`.
 * @example
 * const functionDeclaration = buildInspectExtensionInputDeclaration()
 * // Pass to CDP Runtime.callFunctionOn({ objectId, functionDeclaration, arguments: [{ value: { selector: '#note', text: 'hi', origins: ['http://127.0.0.1:41234'], phase: 'before' } }], returnByValue: true }) -> { result: { value: { ready: true } } }
 */
export function buildInspectExtensionInputDeclaration(): string {
  return `function(input) {
    const collect = ${collectShadowMatches.toString()};
    const hitAt = ${deepHitAtPoint.toString()};
    const activeEl = ${deepActiveElement.toString()};
    const isVisible = ${isEditableTextControlVisible.toString()};
    const checkControl = ${checkEditableTextControl.toString()};
    if (!input.origins.includes(location.origin)) return { ready: false, reason: 'wrong-origin' };
    const matches = collect(input.selector);
    const element = matches[0];
    if (matches.length !== 1 || element !== this || !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement))
      return { ready: false, reason: 'unique-text-control-required' };
    // As {@link inspectInput}: a text that may have gone to another field comes before what became of this one.
    if (input.phase === 'verify' && element.value !== input.text && activeEl() !== element && activeEl() !== document.body)
      return { ready: false, reason: 'input-changed-and-left' };
    const failure = checkControl(element, hitAt, isVisible);
    if (failure) return { ready: false, reason: failure };
    const describe = () => ({ type: element.type, name: element.name, id: element.id, autocomplete: element.autocomplete });
    // The page can make a password field of it as it gets the focus, a moment after the first look.
    if (input.phase === 'verify')
      return element.value === input.text
        ? { control: describe(), ready: activeEl() === element, reason: 'input-focus-changed' }
        : { control: describe(), ready: false, reason: activeEl() === element ? 'input-result-changed' : 'input-changed-and-left' };
    element.focus();
    element.select();
    return {
      ready: activeEl() === element,
      reason: 'input-focus-changed',
      control: describe(),
    };
  }`
}
