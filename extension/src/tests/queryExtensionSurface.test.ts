import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { withPointerAtMiddle } from '../utils/pointerAtMiddleOf'
import { inspectInput } from '../utils/prepareRepositoryInputs'
import { buildInspectExtensionInputDeclaration } from '../utils/queryExtensionSurface'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

// Value: protects=what a content script's own field, in a shadow root too, tells after a text was typed: one that holds the text and handed the keyboard on is right, one that holds another text was changed, and one that also lost the keyboard may never have had the text; fails_when=a right field is told as changed, or a text that went elsewhere as one the app corrected; seam=none; real headless Chrome
test('a field in a shadow root tells a changed text from a keyboard that moved on', async (context) => {
  // Arrange
  const page = await openRealChromePage(
    context,
    `<!doctype html><html><body><input id="next"><div id="host"></div><script>
document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<input id="code">'
</script></body></html>`,
  )
  if (!page) return
  const check = async (value: string, holder: 'code' | 'next') => {
    const { result } = await page.cdp.request('Runtime.evaluate', {
      expression: `(() => {
        const code = document.getElementById('host').shadowRoot.getElementById('code')
        code.value = ${JSON.stringify(value)}
        ;(${JSON.stringify(holder)} === 'code' ? code : document.getElementById('next')).focus()
        return (${buildInspectExtensionInputDeclaration()}).call(code, { selector: '#code', text: 'AB', origins: [location.origin], phase: 'verify' })
      })()`,
      returnByValue: true,
    })
    const { ready, reason } = result.value
    return ready ? 'ready' : reason
  }

  // Act
  const answers = [
    await check('AB', 'code'),
    await check('AB', 'next'),
    await check('X', 'code'),
    await check('X', 'next'),
  ]

  // Assert
  assert.deepEqual(answers, [
    'ready',
    'input-focus-changed',
    'input-result-changed',
    'input-changed-and-left',
  ])
})

for (const { kind, declaration } of [
  { kind: 'a page', declaration: withPointerAtMiddle(inspectInput) },
  {
    kind: 'a content script’s surface',
    declaration: buildInspectExtensionInputDeclaration(),
  },
])
  // Value: protects=a text that went to the field which had the focus by then ends the operation, also when the app switched the first field off meanwhile; fails_when=the switched-off field reads as one nobody could read, and the operation is told as done; seam=none; real headless Chrome
  test(`a field of ${kind} that was switched off says that its text may stand in another one`, async (context) => {
    // Arrange
    const page = await openRealChromePage(
      context,
      '<!doctype html><html><body><input id="code"><input id="next"></body></html>',
    )
    if (!page) return
    const check = async (value: string, next: 'focus' | 'nobody') => {
      const { result } = await page.cdp.request('Runtime.evaluate', {
        expression: `(() => {
          const code = document.getElementById('code'), next = document.getElementById('next')
          code.value = ${JSON.stringify(value)}
          code.disabled = true
          ${next === 'focus' ? 'next.focus()' : 'next.blur()'}
          return (${declaration}).call(code, { selector: '#code', text: 'AB', origins: [location.origin], phase: 'verify' })
        })()`,
        returnByValue: true,
      })
      return result.value.reason
    }

    // Act
    const answers = [
      await check('X', 'focus'),
      await check('AB', 'focus'),
      await check('X', 'nobody'),
    ]

    // Assert
    assert.deepEqual(answers, [
      'input-changed-and-left',
      'input-not-editable',
      'input-not-editable',
    ])
  })
