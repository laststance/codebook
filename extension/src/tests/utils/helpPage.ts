import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'

import { parsePressKey } from '../../utils/pressKey'

import { openRealChromePage } from './realChromePage'

/** A page of Codebook in a real Chrome, used by keyboard and pointer as a learner does. */
export type HelpPage = {
  /** Goes to another address, for a page that a server gives. */
  open(url: string): Promise<void>
  /** Presses one key where the keyboard stands. */
  press(key: string): Promise<void>
  /** Types text through a composing input method, which has not ended the word yet. */
  compose(text: string): Promise<void>
  /** Moves the pointer onto the middle of an element. */
  hover(selector: string): Promise<void>
  /** Clicks the middle of an element. */
  click(selector: string): Promise<void>
  /** Gives an element the keyboard by script. */
  focus(selector: string): Promise<void>
  /** Sizes the pane. */
  resize(width: number, height: number): Promise<void>
  /** Posts a message of the extension into the page. */
  receive(message: unknown): Promise<void>
  /** Reads a value out of the page. */
  read(expression: string): Promise<unknown>
  /** Counts how often the page asked the extension for the editor's Keyboard shortcuts list. */
  requests(): Promise<number>
  /** Counts the moves of the replay the page asked for. */
  moves(): Promise<number>
  /** Names the control the keyboard stands on by its id; empty on the page's body. */
  focused(): Promise<unknown>
  /** Reads the playback slider's place and whether the page's own list is open. */
  readSlider(): Promise<{ isOpen: boolean; value: string }>
  /** Leaves the pane for another part of the editor, which takes the focus off its control. */
  leave(): Promise<void>
  /** Comes back to the pane: the editor gives the focus to the document alone. */
  comeBack(): Promise<void>
}

/** What stands in for the webview's channel: it keeps what the page sends. Written ahead of the page's own policy, which lets only the page's scripts run. */
const CHANNEL =
  '<head><script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => { window.sent.push(message) }, getState: () => undefined, setState() {} })</script>'

/**
 * Opens one of Codebook's own documents in a real headless Chrome, with a stand-in for the webview's channel, for the tests of the ? key and the tooltip that need real key events, a real layout and the browser's own focus.
 * Its test file registers `after(closeRealChrome)`.
 * @param context - The test, which owns the page's cleanup.
 * @param html - The document as the extension writes it into the pane.
 * @returns The page, or `undefined` when the test was skipped without a Chrome.
 * @example const page = await openHelpPage(context, viewportHtml()); if (!page) return
 */
export async function openHelpPage(
  context: TestContext,
  html: string,
): Promise<HelpPage | undefined> {
  const opened = await openRealChromePage(
    context,
    html.replace('<head>', CHANNEL),
  )
  if (!opened) return undefined
  const { cdp } = opened
  // A page of a headless Chrome holds no window's focus of its own.
  await cdp.request('Emulation.setFocusEmulationEnabled', { enabled: true })
  const read = async (expression: string): Promise<unknown> => {
    const { result, exceptionDetails } = await cdp.request('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    assert.equal(exceptionDetails?.exception?.description, undefined)
    return result.value
  }
  const countSent = async (type: string): Promise<number> =>
    Number(
      await read(
        `window.sent.filter((message) => message.type.startsWith(${JSON.stringify(type)})).length`,
      ),
    )
  const middleOf = async (
    selector: string,
  ): Promise<{ x: number; y: number }> => {
    const middle = await read(
      `(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2] })()`,
    )
    assert.ok(Array.isArray(middle))
    return { x: Number(middle[0]), y: Number(middle[1]) }
  }
  const hover = async (selector: string): Promise<void> => {
    await cdp.request('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      ...(await middleOf(selector)),
    })
  }
  return {
    read,
    hover,
    async open(url): Promise<void> {
      const loaded = new Promise<void>((resolve) => {
        cdp.on('Page.loadEventFired', () => resolve())
      })
      await cdp.request('Page.enable', undefined)
      await cdp.request('Page.navigate', { url })
      await loaded
    },
    async press(key): Promise<void> {
      const parsed = parsePressKey(key)
      assert.ok(parsed.ok)
      await cdp.request('Input.dispatchKeyEvent', parsed.event)
      await cdp.request('Input.dispatchKeyEvent', {
        ...parsed.event,
        type: 'keyUp',
      })
    },
    async compose(text): Promise<void> {
      await cdp.request('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
    },
    async click(selector): Promise<void> {
      await hover(selector)
      const at = await middleOf(selector)
      for (const type of ['mousePressed', 'mouseReleased'] as const)
        await cdp.request('Input.dispatchMouseEvent', {
          type,
          ...at,
          button: 'left',
          clickCount: 1,
        })
    },
    async focus(selector): Promise<void> {
      await read(`document.querySelector(${JSON.stringify(selector)}).focus()`)
    },
    async resize(width, height): Promise<void> {
      await cdp.request('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      })
    },
    async receive(message): Promise<void> {
      await read(
        `window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(message)} }))`,
      )
    },
    requests: () => countSent('keyboard-shortcuts'),
    moves: () => countSent('node-history'),
    focused: () => read('document.activeElement.id'),
    async readSlider(): Promise<{ isOpen: boolean; value: string }> {
      const [isOpen, value] = [
        await read(`document.querySelector('dialog[open]') !== null`),
        await read(`document.querySelector('#playhead').value`),
      ]
      return { isOpen: isOpen === true, value: String(value) }
    },
    async leave(): Promise<void> {
      await read(
        `document.activeElement.blur(); window.dispatchEvent(new Event('blur'))`,
      )
    },
    async comeBack(): Promise<void> {
      await read(`window.dispatchEvent(new Event('focus'))`)
    },
  }
}
