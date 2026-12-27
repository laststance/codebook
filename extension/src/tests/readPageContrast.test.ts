import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'

import { openHelpPage } from './utils/helpPage'
import { readPageContrast } from './utils/readPageContrast'
import { closeRealChrome } from './utils/realChromePage'

after(closeRealChrome)

/** Measures a page with this body in a real Chrome. @returns What {@link readPageContrast} finds, or `undefined` when the test was skipped without a Chrome. @example await contrastOf(context, '<p>Hello</p>') // => { textCount: 1, faintTexts: [], … } */
async function contrastOf(
  context: TestContext,
  body: string,
): Promise<Record<string, unknown> | undefined> {
  const page = await openHelpPage(
    context,
    `<!doctype html><html><head></head><body style="background:#fff">${body}</body></html>`,
  )
  if (!page) return undefined
  const answer = await page.read(`(${readPageContrast.toString()})()`)
  assert.ok(typeof answer === 'object' && answer !== null)
  return { ...answer }
}

for (const [parent, opacity, faintTexts] of [
  ['faded by half', 0.5, ['p “Read me” 3.97']],
  ['not faded', 1, []],
] as const)
  // protects=the check of the four editor themes misses a text that a learner cannot read inside a faded part of a page; fails_when=a ground inside a faded parent counts as if it were not faded, so that white on black reads 21:1; no_claim=blend modes, filters and pictures under a text
  test(`white words on a black ground inside a parent that is ${parent} are measured as Chrome paints them`, async (context) => {
    // Arrange, Act
    const contrast = await contrastOf(
      context,
      `<div style="background:#000;opacity:${opacity}"><p style="background:#000;color:#fff">Read me</p></div>`,
    )
    if (!contrast) return

    // Assert
    assert.equal(contrast.textCount, 1)
    assert.deepEqual(contrast.faintTexts, faintTexts)
  })

for (const [edge, border, faintShapes] of [
  ['no width', '0 solid #fff', ['button.operation-mark 1']],
  ['the style none', '3px none #fff', ['button.operation-mark 1']],
  ['the style hidden', '3px hidden #fff', ['button.operation-mark 1']],
  ['a width and a style', '1px solid #fff', []],
] as const)
  // protects=the check of the four editor themes passes an operation's mark whose shape nobody sees; fails_when=the color of a border that is not painted counts as the mark's edge; no_claim=a mark drawn by a shadow or a picture
  test(`a mark without a ground whose white border has ${edge} ${faintShapes.length ? 'has no shape' : 'has its shape'} on black`, async (context) => {
    // Arrange, Act
    const contrast = await contrastOf(
      context,
      `<div style="background:#000"><button class="operation-mark" style="background:transparent;border:${border};color:#fff">3</button></div>`,
    )
    if (!contrast) return

    // Assert
    assert.deepEqual(contrast.faintShapes, faintShapes)
  })

// protects=a pressed choice that differs by its color alone passes as marked by its form; fails_when=a thick border in a color nobody sees counts; no_claim=which form a learner notices
test('a pressed choice whose thick border is transparent is marked by color alone, and one with a border that is seen is not', async (context) => {
  // Arrange, Act
  const contrast = await contrastOf(
    context,
    '<button id="unseen" aria-pressed="true" style="border:2px solid transparent;font-weight:400">light</button><button id="seen" aria-pressed="true" style="border:2px solid #000;font-weight:400">dark</button>',
  )
  if (!contrast) return

  // Assert
  assert.deepEqual(contrast.colorOnlyMarks, ['button#unseen'])
})
