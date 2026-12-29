import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { pointerAtMiddleOf } from '../utils/pointerAtMiddleOf'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

/** A link that starts at the end of one line and ends at the start of the next, so the middle of both together lies in neither. */
const WRAPPED = `<style>p { width: 200px; font: 20px/30px monospace; margin: 0 }</style>
<p>Or go there<a id="link" href="#next"> with it now</a></p>`

for (const { says, page, lines, meets, isInLink } of [
  {
    says: 'over two lines can be pressed',
    page: WRAPPED,
    lines: 2,
    meets: 'element',
    isInLink: true,
  },
  {
    says: 'over two lines cannot be pressed under a layer that covers both',
    page: `${WRAPPED}<div style="position: fixed; inset: 0"></div>`,
    lines: 2,
    meets: 'other',
    isInLink: false,
  },
  {
    // Chrome gives such a link two more boxes without a size, at the corners that the layer leaves free.
    says: 'around a card cannot be pressed under a layer that covers its middle',
    page: `<div style="width: 300px"><a id="link" href="#next"><div style="height: 100px">Card</div></a></div>
<div style="position: absolute; left: 60px; top: 20px; width: 200px; height: 60px; background: white"></div>`,
    lines: 3,
    meets: 'other',
    isInLink: false,
  },
])
  // Value: protects=a learner's question about a link whose text is wrapped, which any narrow page has; fails_when=only the middle of its whole box is looked at, where a drive of Cycle 0204 part 3 was refused with click-target-obscured
  test(`a link ${says}`, async (context) => {
    // Arrange
    const chrome = await openRealChromePage(context, page)
    if (!chrome) return

    // Act
    const { result } = await chrome.cdp.request('Runtime.evaluate', {
      expression: `(() => {
        const link = document.querySelector('#link')
        const { x, y, meets } = (${pointerAtMiddleOf.toString()})(link)
        return { lines: link.getClientRects().length, meets, isInLink: document.elementFromPoint(x, y) === link }
      })()`,
      returnByValue: true,
    })

    // Assert
    assert.deepEqual(result.value, { lines, meets, isInLink })
  })
