import { readerDomFlowText } from './readerDomFlowText.mjs'

/**
 * Makes the tools the flow of a family of figures works with: how a case is recorded, how a page of the sample Wiki is opened, and what tells that nothing moves.
 *
 * Called in the page by the text of {@link figureFlowText}; it runs in the browser CLI as text, so it uses only its arguments and what it defines itself.
 * @param page - The browser page.
 * @param options - The flow's options: `url`, the address of the served Wiki.
 * @param collected - The lists the flow adds its cases and page errors to.
 * @returns
 * - `record(name, actual, checks)`: adds one case; it passed when every named check of it holds
 * - `openWiki(width, height, pagePath)`: opens a page at a viewport and waits until its script has written the freshness of the changed source
 * - `motionOf()`: how many animations run, and how many parts of a figure have a transition or an animation
 * @example
 * const { record } = figureTools(page, options, collected)
 * record('the tree folds', { rows: 3 }, { isFolded: true })
 */
function figureTools(page, options, { cases, errors }) {
  page.on('pageerror', (error) => errors.push(String(error)))
  page.setDefaultTimeout(5_000)
  return {
    record: (name, actual, checks) =>
      cases.push({
        name,
        actual: { ...actual, checks },
        passed: Object.values(checks).every(Boolean),
      }),
    openWiki: async (width, height, pagePath) => {
      await page.setViewportSize({ width, height })
      await page.goto(`${options.url}${pagePath}`)
      await page.waitForFunction(
        () =>
          document.querySelector('[data-codebook-freshness]').textContent ===
          'Source changed · Update available',
      )
    },
    motionOf: () =>
      page.evaluate(() => ({
        running: document.getAnimations().length,
        transitions: [
          ...document.querySelectorAll('figure[data-explainer] *'),
        ].filter(
          (element) =>
            getComputedStyle(element).transitionDuration !== '0s' ||
            getComputedStyle(element).animationName !== 'none',
        ).length,
      })),
  }
}

/**
 * Writes the text of the file the browser CLI loads to run the flow of one family of figures, as {@link readerDomFlowText} does for the main flow.
 *
 * Why a flow of its own: each family brings its cases in a file of its own (`scripts/wiki-figures/`), so two people who add a family change no common script, and each flow has the time limit of one.
 * Called by `wiki-reader-dom-qa.mjs` once for each family and once for the cases on finding the way (`scripts/wiki-way/`), after its main flow.
 * @param check - The cases, `(page, options, tools) => …`, with the tools of {@link figureTools}.
 * @param options - What the cases need; it must survive `JSON.stringify`.
 * @returns The file's text.
 * @example
 * figureFlowText(async (page, options, { record }) => record('opens', {}, { isOpen: true }), { url: 'http://127.0.0.1:1/w/t/' })
 */
export const figureFlowText = (check, options) =>
  readerDomFlowText(
    {
      toString: () =>
        `(page, options, collected) => (${check.toString()})(page, options, (${figureTools.toString()})(page, options, collected))`,
    },
    options,
  )
