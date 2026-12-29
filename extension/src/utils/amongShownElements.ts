/**
 * Says whether React keeps an element in the document without showing it: itself or a box around it has the style React writes for that.
 *
 * Why it exists: Next 16 with Cache Components keeps the pages before in the document, and React keeps what a Suspense boundary replaces by its fallback. React marks the outermost elements with `display: none !important` in their style attribute, which stylesheets and most code never write there.
 * Serialized into the page by {@link amongShownElements} and by the watcher of secret fields ({@link SecretFrameGate}); must remain self-contained.
 * @param element - Any element of the document.
 * @example isKeptHidden(document.querySelector('h1')) // => true for the heading of the page before
 */
export function isKeptHidden(element: Element): boolean {
  // A form answers `form.parentElement` with its own field of that name, so the document's own reading is used.
  const parentOf = Object.getOwnPropertyDescriptor(
    Node.prototype,
    'parentElement',
  )?.get
  for (
    let box: Element | null = element;
    box;
    box = parentOf?.call(box) ?? null
  )
    if (
      'style' in box &&
      box.style instanceof CSSStyleDeclaration &&
      box.style.getPropertyValue('display') === 'none' &&
      box.style.getPropertyPriority('display') === 'important'
    )
      return true
  return false
}

/**
 * Stands in for `document` in page code that looks for elements by a selector: it finds only what React shows, and everything else is the document's own.
 * Serialized into the page by {@link amongShownElements}; must remain self-contained.
 */
function shownDocument(isHidden: typeof isKeptHidden): Document {
  return new Proxy(document, {
    get: (target, name): unknown => {
      if (name === 'querySelectorAll')
        return (selector: string): Element[] =>
          Array.from(target.querySelectorAll(selector)).filter(
            (element) => !isHidden(element),
          )
      const value: unknown = Reflect.get(target, name)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * Rewrites an expression for the page so that its selectors do not find what React keeps hidden.
 *
 * Why it exists: a selector that names one button on the screen matches the same button of the page before, too, and a text of that page would pass for one the learner sees.
 * Called by {@link ConfiguredBrowserRun} for every read of conditions and every search for a control; the watcher that keeps secrets out of pictures looks at the whole document and does not use it.
 * @param expression - An expression that uses `document`.
 * @returns The expression to evaluate in the page.
 * @example amongShownElements("document.querySelectorAll('h1').length") // => 1 in the page while the page before is kept with a heading of its own
 */
export function amongShownElements(expression: string): string {
  return `((document) => (${expression}))((${shownDocument.toString()})(${isKeptHidden.toString()}))`
}

/** Whether page code looks for elements by a selector; other code needs no other document. */
const isSearch = (code: unknown): code is string =>
  typeof code === 'string' && code.includes('querySelectorAll')

/**
 * Rewrites a command that evaluates page code as {@link amongShownElements} does; any other command stays as it is.
 * Called by {@link ConfiguredBrowserRun} for the engine that prepares and sends operations.
 * @param method - The CDP method.
 * @param params - Its parameters.
 * @returns The parameters to send.
 * @example commandAmongShownElements('Runtime.evaluate', { expression: "document.querySelectorAll('#q').length" })
 */
export function commandAmongShownElements<Params extends object | undefined>(
  method: string,
  params: Params,
): Params {
  if (params === undefined) return params
  if (
    method === 'Runtime.evaluate' &&
    'expression' in params &&
    isSearch(params.expression)
  )
    return { ...params, expression: amongShownElements(params.expression) }
  if (
    method === 'Runtime.callFunctionOn' &&
    'functionDeclaration' in params &&
    isSearch(params.functionDeclaration)
  )
    return {
      ...params,
      functionDeclaration: `function(...args) { return (${amongShownElements(params.functionDeclaration)}).apply(this, args); }`,
    }
  return params
}
