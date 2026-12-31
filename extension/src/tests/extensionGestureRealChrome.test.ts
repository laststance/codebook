// Real-Chrome tests of the right click and the drag of an extension run, over made-up pages: what the page gets, and what Codebook tells of what it did not get.
// Runbook: pnpm --dir extension build && node --test --test-timeout=60000 extension/dist/tests/extensionGestureRealChrome.test.js
import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  dragOf,
  failureOf,
  openGesturePage,
  rightClickOn,
} from './utils/gestureHarness'
import { closeRealChrome } from './utils/realChromePage'

after(closeRealChrome)

/** Two boxes, one below the other, and a page that notes the events it gets with the element that got them. */
const shelf = (script: string, more = ''): string => `<!doctype html>
<style>
  body { margin: 20px; height: 500px }
  .box { width: 120px; height: 40px; margin: 12px 0; background: #cde; touch-action: none; user-select: none }
</style>
<div id="tea" class="box">Tea</div>
<div id="bread" class="box">Bread</div>
<div id="milk" class="box">Milk</div>
<p id="state"></p>${more}
<script>
  const tea = document.querySelector('#tea'), bread = document.querySelector('#bread'), state = document.querySelector('#state')
  window.seen = []
  for (const name of ['mousedown', 'contextmenu', 'dragstart', 'dragenter', 'drop', 'dragend', 'pointerup', 'mouseup'])
    document.addEventListener(name, (event) => window.seen.push(name + ' ' + (event.target.id || event.target.localName)), true)
  ${script}
</script>`

/** A box that the browser drags, and one that takes it. */
const BROWSER_DRAG = `
  tea.draggable = true
  tea.addEventListener('dragstart', (event) => event.dataTransfer.setData('text/plain', 'a cup'))
  bread.addEventListener('dragover', (event) => event.preventDefault())
  bread.addEventListener('drop', (event) => { event.preventDefault(); state.textContent = 'Bread got ' + event.dataTransfer.getData('text/plain') })`

/** A box that the page moves by the pointer, and says over which other box it was let go. */
const POINTER_DRAG = `
  tea.addEventListener('pointerdown', () => {
    const up = (event) => {
      document.removeEventListener('pointerup', up)
      const below = document.elementsFromPoint(event.clientX, event.clientY).find((element) => element.className === 'box' && element !== tea)
      state.textContent = 'Let go over ' + below?.id
    }
    document.addEventListener('pointerup', up)
  })`

// Value: protects=a question about a page's own menu is answered: the page's handler of the right click runs, once; fails_when=the button is another one, the page gets no contextmenu, or a sentence tells of something missing; no_claim=the order on another system than the one of the test, the browser's own menu
test("a right click opens the page's own menu", async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(
      `tea.addEventListener('contextmenu', (event) => { event.preventDefault(); state.textContent = 'Menu of Tea, button ' + event.button })`,
    ),
  )
  if (!page) return

  // Act
  await page.perform(rightClickOn('#tea'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Menu of Tea, button 2')
  assert.deepEqual(
    await page.read(
      'window.seen.filter((entry) => !entry.startsWith("pointer")).sort()',
    ),
    ['contextmenu tea', 'mousedown tea', 'mouseup tea'],
  )
  assert.deepEqual(page.told, {
    notes: [],
    begun: [1],
    inputs: ['mousePressed', 'mouseReleased'],
  })
})

// Value: protects=Codebook never says that a menu was asked for where it saw nothing of it, nor that the page got nothing; fails_when=the sentence is missing, or claims more than what was seen; no_claim=who stopped the event
test('a right click whose event nobody sees is told as not seen', async (context) => {
  // Arrange: a listener of the page at the window keeps the event from every later one.
  const page = await openGesturePage(
    context,
    shelf(
      `window.addEventListener('contextmenu', (event) => event.stopImmediatePropagation(), true)`,
    ),
  )
  if (!page) return

  // Act
  await page.perform(rightClickOn('#tea'))

  // Assert
  assert.deepEqual(page.told.notes, [
    'Operation 1 (Open the menu): the right button was pressed, but Codebook saw no contextmenu event on the page. The page may have stopped the event before others could see it.',
  ])
})

// Value: protects=a drag of the browser reaches dragstart and drop with a stop in each, and the page gets its own data; fails_when=an input is sent while a stop is open, the drop is lost, or the page hears a release that a drag by hand never gives; no_claim=the editor's debugger
test('a drag stops in dragstart and in drop, and brings the data to the target', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(
      `${BROWSER_DRAG}
  tea.addEventListener('dragstart', () => { debugger })
  bread.addEventListener('drop', () => { debugger })`,
    ),
  )
  if (!page) return
  const { pauses, told } = page

  // Act
  const receipt = await page.executor.run(dragOf('#tea', '#bread'))
  const inputsAtDragstart = [...told.inputs]
  await page.resume()
  await waitUntil(
    () => told.inputs.at(-1) === 'drop' && pauses.isPaused(),
    'the stop in drop',
  )
  const inputsAtDrop = [...told.inputs]
  await page.resume()
  await receipt.completed

  // Assert
  assert.equal(receipt.outcome, 'paused')
  assert.deepEqual(inputsAtDragstart, [
    'mouseMoved',
    'mousePressed',
    'mouseMoved',
    'mouseMoved',
  ])
  assert.deepEqual(inputsAtDrop.slice(-4), [
    'dragEnter',
    'dragOver',
    'dragOver',
    'drop',
  ])
  assert.equal(await page.read('state.textContent'), 'Bread got a cup')
  assert.deepEqual(await page.read('window.seen'), [
    'mousedown tea',
    'dragstart tea',
    'dragenter bread',
    'drop bread',
    'dragend tea',
  ])
  assert.deepEqual(told.notes, [
    'Operation 1 (Move Tea): a stop stood in drop, so the page got dragend only afterwards, and with dropEffect none, as if nothing had been dropped.',
  ])
})

// Value: protects=a page that takes the dragged element away in drop, as one that draws its list anew, hears its end once, as by hand; fails_when=Codebook brings a second dragend, or tells of one that nobody saw; no_claim=pages that keep the element
test('a page that takes the dragged element away in drop gets no second dragend', async (context) => {
  // Arrange: the element's own listener hears dragend also when the element is on the page no more.
  const page = await openGesturePage(
    context,
    shelf(`tea.draggable = true
  let ends = 0
  tea.addEventListener('dragend', () => { ends += 1 })
  bread.addEventListener('dragover', (event) => event.preventDefault())
  bread.addEventListener('drop', () => tea.remove())`),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('ends'), 1)
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=a page that reads dropEffect in dragend, as many lists do to tell a drop from a drag that was given up, reads none after a stop in drop, and the learner is told so also when the page took the dragged element away; fails_when=the note is missing although the page read none; no_claim=a drop in which nothing paused
test('a stop in the drop of a list that draws itself anew is told with what the page read afterwards', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(`tea.draggable = true
  window.effects = []
  tea.addEventListener('dragstart', (event) => { event.dataTransfer.effectAllowed = 'move' })
  tea.addEventListener('dragend', (event) => window.effects.push(event.dataTransfer.dropEffect))
  bread.addEventListener('dragover', (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move' })
  bread.addEventListener('drop', () => { tea.remove(); debugger })`),
  )
  if (!page) return
  const { pauses, told } = page

  // Act
  const receipt = await page.executor.run(dragOf('#tea', '#bread'))
  await waitUntil(() => pauses.isPaused(), 'the stop in drop')
  await page.resume()
  await receipt.completed

  // Assert
  assert.deepEqual(await page.read('window.effects'), ['none'])
  assert.deepEqual(told.notes, [
    'Operation 1 (Move Tea): a stop stood in drop, so the page got dragend only afterwards, and with dropEffect none, as if nothing had been dropped.',
  ])
})

// Value: protects=each stop on the way of a drag shows the state of that moment, and the page hears the end of its drag, although an editor's debugger tells of a pause later than the page stands in it; fails_when=an input is sent to the page that stands, the drop or dragend is lost, or the learner is not told that dragend came late; no_claim=how late an editor tells
test('a drag through stops that the run hears of late loses nothing', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(`tea.draggable = true
  window.effects = []
  let isOver = false
  tea.addEventListener('dragstart', (event) => { event.dataTransfer.effectAllowed = 'move'; debugger })
  tea.addEventListener('dragend', (event) => window.effects.push(event.dataTransfer.dropEffect))
  bread.addEventListener('dragover', (event) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (isOver) return
    isOver = true
    debugger
  })
  bread.addEventListener('drop', () => { debugger })`),
    {},
    300,
  )
  if (!page) return
  const { pauses, told } = page
  const inputsAtStops: (string | undefined)[] = []

  // Act
  const receipt = await page.executor.run(dragOf('#tea', '#bread'))
  for (const name of ['dragstart', 'dragover', 'drop']) {
    await waitUntil(() => pauses.isPaused(), `the stop in ${name}`)
    inputsAtStops.push(told.inputs.at(-1))
    await page.resume()
    await waitUntil(() => !pauses.isPaused(), `the end of the stop in ${name}`)
  }
  await receipt.completed

  // Assert
  assert.deepEqual(inputsAtStops, ['mouseMoved', 'dragOver', 'drop'])
  assert.deepEqual(await page.read('window.effects'), ['none'])
  assert.deepEqual(told.notes, [
    'Operation 1 (Move Tea): a stop stood in drop, so the page got dragend only afterwards, and with dropEffect none, as if nothing had been dropped.',
  ])
})

// Value: protects=a text that goes into a field which the page turns into a password field at the focus, as many sign-in forms do against autofill, counts as a secret in the end; fails_when=the look at the focus, a moment too early, is the last one, or the refusal of a typed text leaves it told as plain; no_claim=how a title hides it (ownedChromeExtensionRunOperations.test.ts)
test('a field that becomes a password field as it gets the focus counts as a secret', async (context) => {
  // Arrange
  const told: string[] = []
  const page = await openGesturePage(
    context,
    shelf(
      `for (const id of ['code', 'pin']) {
    const field = document.querySelector('#' + id)
    field.addEventListener('focus', () => queueMicrotask(() => { field.type = 'password' }))
  }`,
      '<input id="code"><input id="pin">',
    ),
    {
      onInputClassified: (index, input, isSecret) =>
        void told.push(`${index}.${input} ${isSecret ? 'secret' : 'plain'}`),
    },
  )
  if (!page) return

  // Act
  await page.perform({
    index: 1,
    title: 'Send',
    kind: 'click',
    selector: '#milk',
    inputs: [{ selector: '#code', text: 'river lantern' }],
  })
  const refusal = await failureOf(
    page.perform({
      index: 2,
      title: 'Type the pin',
      kind: 'text',
      selector: '#pin',
      text: 'garden gate',
      inputs: [],
    }),
  )

  // Assert
  assert.equal(await page.read("document.querySelector('#pin').value"), '')
  assert.match(refusal.message, /was not sent/)
  assert.deepEqual(
    [told.filter((line) => line.startsWith('1')).at(-1), told.at(-1)],
    ['1.1 secret', '2.1 secret'],
  )
})

// Value: protects=the learner is told that nobody saw the end of a drag which the page hides, and the page is sent one end more at most; fails_when=nothing is said of it, or Codebook ends the drag at each look; no_claim=what the page does with the event
test('an end of a drag that the page hides from others is told as not seen', async (context) => {
  // Arrange: the page's own listener at the window comes first and keeps the event from every later one.
  const page = await openGesturePage(
    context,
    shelf(`${BROWSER_DRAG}
  window.ends = 0
  window.addEventListener('dragend', (event) => { window.ends += 1; event.stopImmediatePropagation() }, true)
  bread.addEventListener('drop', () => { debugger })`),
  )
  if (!page) return
  const { pauses, told } = page

  // Act
  const receipt = await page.executor.run(dragOf('#tea', '#bread'))
  await waitUntil(() => pauses.isPaused(), 'the stop in drop')
  await page.resume()
  await receipt.completed

  // Assert
  assert.equal(await page.read('window.ends'), 1)
  assert.equal(told.inputs.filter((type) => type === 'dragCancel').length, 1)
  assert.deepEqual(told.notes, [
    'Operation 1 (Move Tea): Codebook saw no dragend event on the page after the drop. The page may have stopped the event before others could see it.',
  ])
})

// Value: protects=a page that asks in drop whether to move, a common question, hears the end of its drag once and as it went; fails_when=Codebook ends the drag a second time behind the question, or tells of a stop that was none; no_claim=a question that nobody answers
test('a drag whose drop asks a question ends as it went', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(`tea.draggable = true
  window.effects = []
  tea.addEventListener('dragstart', (event) => { event.dataTransfer.effectAllowed = 'move' })
  tea.addEventListener('dragend', (event) => window.effects.push(event.dataTransfer.dropEffect))
  bread.addEventListener('dragover', (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move' })
  bread.addEventListener('drop', () => { state.textContent = confirm('Move Tea?') ? 'moved' : 'kept' })`),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread', 'accept'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'moved')
  assert.deepEqual(await page.read('window.effects'), ['move'])
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=a page that keeps what is dragged in a variable, and gives the browser no data, is dragged all the same; fails_when=the drag waits for data that the page never sets; no_claim=what the data would be
test('a drag of a page that sets no data ends with its drop', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(`tea.draggable = true
  let held
  tea.addEventListener('dragstart', () => { held = 'Tea' })
  bread.addEventListener('dragover', (event) => event.preventDefault())
  bread.addEventListener('drop', () => { state.textContent = 'Bread got ' + held })`),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Bread got Tea')
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=after a drag the page goes on as before: the next right click and the next drag of the same run reach it; fails_when=the button stays held, or a later drag never begins; no_claim=other actions
test('a right click and a second drag follow a drag on the same page', async (context) => {
  // Arrange
  const page = await openGesturePage(context, shelf(BROWSER_DRAG))
  if (!page) return
  await page.perform(dragOf('#tea', '#bread'))
  await page.read('window.seen.length = 0')

  // Act
  await page.perform(rightClickOn('#milk'))
  const afterRightClick = await page.read('window.seen.splice(0)')
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.deepEqual((afterRightClick as string[]).sort(), [
    'contextmenu milk',
    'mousedown milk',
    'mouseup milk',
    'pointerup milk',
  ])
  assert.deepEqual(await page.read('window.seen'), [
    'mousedown tea',
    'dragstart tea',
    'dragenter bread',
    'drop bread',
    'dragend tea',
  ])
})

// Value: protects=a list that moves its entries by the pointer is dragged as by hand; fails_when=the browser's drag events are sent to it, or the button is let go elsewhere; no_claim=touch
test('a page that follows the pointer itself gets the release over the target', async (context) => {
  // Arrange
  const page = await openGesturePage(context, shelf(POINTER_DRAG))
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Let go over bread')
  assert.equal(await page.read('window.seen.at(-1)'), 'mouseup bread')
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=a list whose entry holds the pointer, with a preview that goes with it, is not told as let go elsewhere: the release goes to the entry by the platform's rule; fails_when=a sentence says that another element got the release; no_claim=what the page does with it
test('an entry that holds the pointer under a preview is let go over its target without a sentence', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(
      `const preview = document.querySelector('#preview')
  tea.addEventListener('pointerdown', (event) => {
    tea.setPointerCapture(event.pointerId)
    tea.addEventListener('pointermove', (move) => { preview.style.cssText = 'position: fixed; width: 80px; height: 30px; background: #fea; left: ' + (move.clientX - 10) + 'px; top: ' + (move.clientY - 10) + 'px' })
    tea.addEventListener('pointerup', (up) => {
      preview.hidden = true
      state.textContent = 'Let go over ' + document.elementFromPoint(up.clientX, up.clientY).id
    })
  })`,
      '<div id="preview"></div>',
    ),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Let go over bread')
  assert.equal(await page.read('window.seen.includes("pointerup tea")'), true)
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=a preview that takes the release itself is the page's own way too, and no sentence tells of another element; fails_when=the topmost element is taken for the end of the drag; no_claim=what the page does with it
test('a preview that takes the release over the target brings no sentence', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(
      `const preview = document.querySelector('#preview')
  tea.addEventListener('pointerdown', () => document.addEventListener('pointermove', (move) => { preview.style.cssText = 'position: fixed; width: 80px; height: 30px; background: #fea; left: ' + (move.clientX - 10) + 'px; top: ' + (move.clientY - 10) + 'px' }))`,
      '<div id="preview"></div>',
    ),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(
    await page.read('window.seen.includes("pointerup preview")'),
    true,
  )
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=a page that keeps the browser from dragging and moves the entry itself is dragged by the pointer, and the learner reads why no drop came; fails_when=Codebook waits for a drag that never begins, or tells nothing; no_claim=why the page does so
test('a page that prevents dragstart is dragged by the pointer, and the learner is told', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(`${POINTER_DRAG}
  tea.draggable = true
  tea.addEventListener('dragstart', (event) => event.preventDefault())`),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Let go over bread')
  assert.deepEqual(page.told.notes, [
    'Operation 1 (Move Tea): the page did not let the browser drag (it prevented dragstart), so Codebook went on with the pointer alone, as a hand does.',
  ])
})

// Value: protects=a drop that the page does not accept is never told as one: the run goes on and the learner reads that no drop came; fails_when=the action fails, or its answer reads as a drop; no_claim=why the page does not accept it
test('a target that does not accept the drop gets none, and the learner is told', async (context) => {
  // Arrange
  const page = await openGesturePage(context, shelf('tea.draggable = true'))
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(
    await page.read('window.seen.some((entry) => entry.startsWith("drop"))'),
    false,
  )
  assert.deepEqual(page.told.notes, [
    'Operation 1 (Move Tea): the drag was let go at its target, but Codebook saw no drop event on the page: a page gets none where it does not accept the drop.',
  ])
})

// Value: protects=a drag onto something that lies under a cover is refused before the page gets anything, and the run can go on; fails_when=the cover gets the drop, the first input is sent, or the refusal ends the run; no_claim=a cover that comes later
test('a drag onto a covered target is refused with nothing sent', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(
      BROWSER_DRAG,
      '<div style="position: fixed; left: 0; top: 70px; width: 400px; height: 45px; background: #eee"></div>',
    ),
  )
  if (!page) return

  // Act
  const failure = await failureOf(page.perform(dragOf('#tea', '#bread')))

  // Assert
  assert.equal(failure.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(
    failure.message,
    'Operation 1 (Move Tea) was not sent: the pointer does not reach #bread: something else covers it.',
  )
  assert.deepEqual(failure.details, {
    clickIndex: 1,
    sent: 'not-sent',
    reason: 'element-obscured',
  })
  assert.deepEqual(page.told, { notes: [], begun: [], inputs: [] })
})

// Value: protects=two ends that never stand on the screen together are refused with both places, instead of a drag that lets go somewhere else; fails_when=the drag is sent, or the message leaves one place out; no_claim=a page that scrolls while something is dragged
test('a drag over more than a screen is refused and names both places', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(BROWSER_DRAG + `; bread.style.marginTop = '4000px'`),
  )
  if (!page) return

  // Act
  const failure = await failureOf(page.perform(dragOf('#tea', '#bread')))

  // Assert
  assert.equal(failure.details?.reason, 'not-seen-at-once')
  assert.match(
    failure.message,
    /^Operation 1 \(Move Tea\) was not sent: its two ends cannot be seen at once, and a drag does not scroll\. With #bread in sight, #tea is at 80, -\d+ and #bread at 80, \d+, and the page shows \d+ × \d+\. Choose two elements that stand nearer to each other\.$/,
  )
  assert.deepEqual(page.told.inputs, [])
})

// Value: protects=two ends that fit on the screen together are dragged also when the first one in the middle would push the other out; fails_when=an ordinary long page is refused; no_claim=lists that scroll by themselves
test('a drag is made where both ends fit on the screen once the page is scrolled for both', async (context) => {
  // Arrange: from the top of the visible part to its bottom, on a page of several screens.
  const page = await openGesturePage(
    context,
    shelf(
      `${BROWSER_DRAG}
  tea.style.marginTop = '2000px'
  bread.style.marginTop = (innerHeight - 160) + 'px'
  document.body.style.height = '6000px'`,
    ),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Bread got a cup')
})

for (const { name, script } of [
  {
    name: 'puts another element in its place',
    script: `const jam = document.createElement('div')
    jam.id = 'jam'
    jam.className = 'box'
    bread.replaceWith(jam)`,
  },
  {
    name: 'draws it anew somewhere else',
    script: `const moved = bread.cloneNode(true)
    moved.style.marginTop = '200px'
    bread.replaceWith(moved)`,
  },
  {
    name: 'draws it anew twice',
    script: 'bread.replaceWith(bread.cloneNode(true), bread.cloneNode(true))',
  },
]) {
  // Value: protects=a drop never goes to something that is not the declared target, or where nobody can say which one it is: the run ends before the button is let go; fails_when=another element gets the drop; no_claim=whether the page would have taken it
  test(`a page that takes the target away and ${name} ends the drag before the drop`, async (context) => {
    // Arrange
    const page = await openGesturePage(
      context,
      shelf(`tea.draggable = true
  document.addEventListener('dragover', (event) => event.preventDefault())
  document.addEventListener('dragover', () => {
    ${script}
  }, { once: true })`),
    )
    if (!page) return

    // Act
    const failure = await failureOf(page.perform(dragOf('#tea', '#bread')))

    // Assert
    assert.equal(failure.code, 'INPUT_PARTIAL')
    assert.equal(
      failure.message,
      'Operation 1 (Move Tea) did not end: the page took the target (#bread) away while it was dragged over, so nothing was let go.',
    )
    assert.deepEqual(failure.details, {
      clickIndex: 1,
      sent: 'partly',
      reason: 'drag-target-gone',
    })
    assert.equal(page.told.inputs.includes('drop'), false)
    assert.deepEqual(page.told.notes, [
      'Operation 1 (Move Tea) did not end: the page got only the first part of it.',
    ])
  })
}

/** A list that is drawn anew from its data, as pages without a library do; `script` says when. */
const redrawnList = (script: string): string => `<!doctype html>
<style>li { height: 30px; margin: 6px 0 }</style>
<ul id="list"></ul><p id="state"></p>
<script>
  let rows = ['tea', 'bread', 'milk'], held
  const list = document.querySelector('#list'), state = document.querySelector('#state')
  const put = (over) => {
    rows = rows.filter((id) => id !== held)
    rows.splice(rows.indexOf(over) + 1, 0, held)
    draw()
    state.textContent = rows.join(' ')
  }
  const draw = () => list.replaceChildren(...rows.map((id) => {
    const row = Object.assign(document.createElement('li'), { id, textContent: id, draggable: true })
    row.addEventListener('dragover', (event) => event.preventDefault())
    row.addEventListener('drop', () => put(id))
    return row
  }))
  list.addEventListener('dragstart', (event) => { held = event.target.id })
  draw()
  ${script}
</script>`

for (const { name, script, more } of [
  {
    name: 'once the drag has begun',
    script: "list.addEventListener('dragstart', () => setTimeout(draw))",
    more: '',
  },
  {
    // The browser asks the page once more right before the drop, and lets go on the row that it asked, which is on the page no more.
    name: 'at each move over it',
    script: "list.addEventListener('dragover', draw)",
    more: ' Then the drag was let go at its target, but Codebook saw no drop event on the page: a page gets none where it does not accept the drop, or where it takes the target away in that moment, which alone gets the event then.',
  },
]) {
  // Value: protects=a list that draws its rows anew during a drag is dragged as by hand, and the learner reads that its target is a new element; fails_when=the run ends because the first element is gone, or the drop is told as one on another element; no_claim=lists that show the row at its new place meanwhile
  test(`a list that draws its rows anew ${name} gets the drop on the row of that name`, async (context) => {
    // Arrange
    const page = await openGesturePage(context, redrawnList(script))
    if (!page) return

    // Act
    await page.perform(dragOf('#tea', '#milk'))

    // Assert
    assert.equal(await page.read('state.textContent'), 'bread milk tea')
    assert.deepEqual(page.told.notes, [
      `Operation 1 (Move Tea): the page drew the target anew while it answered the drag, so Codebook let go on the element that its selector names now.${more}`,
    ])
  })
}

// Value: protects=a list that draws its rows anew as the button goes down, to mark the row, is not told as if another row had been dragged; fails_when=a sentence says so; no_claim=a page that puts another row there
test('a list that draws its rows anew at the press is dragged without a sentence about another row', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    redrawnList("list.addEventListener('pointerdown', draw)"),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#milk'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'bread milk tea')
  assert.deepEqual(page.told.notes, [
    'Operation 1 (Move Tea): the page drew the target anew while it answered the drag, so Codebook let go on the element that its selector names now.',
  ])
})

// Value: protects=what the page lays over an entry as the pointer comes, and has dragged in its place, is never told as the declared entry; fails_when=no sentence names the other element; no_claim=why the page does so
test('a cover that comes with the pointer and is dragged instead is named', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(
      `document.addEventListener('dragstart', (event) => event.dataTransfer.setData('text/plain', event.target.id))
  tea.draggable = true
  tea.addEventListener('mouseenter', () => { document.querySelector('#cover').hidden = false })
  bread.addEventListener('dragover', (event) => event.preventDefault())
  bread.addEventListener('drop', (event) => { state.textContent = 'Bread got ' + event.dataTransfer.getData('text/plain') })`,
      '<div id="cover" draggable="true" hidden style="position: absolute; left: 20px; top: 20px; width: 120px; height: 50px; background: #fcc"></div>',
    ),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Bread got cover')
  assert.deepEqual(page.told.notes, [
    'Operation 1 (Move Tea): the page got its pointerdown on div#cover, not on the element that was to be dragged.',
  ])
})

// Value: protects=an entry that moves away as the pointer comes is not told as dragged when the press went to what stands there then; fails_when=no sentence names it; no_claim=what the page does with the press
test('an entry that moves away before the press is told as not taken', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(
      `tea.addEventListener('mouseenter', () => { tea.style.transform = 'translateX(400px)' })`,
    ),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.deepEqual(page.told.notes, [
    'Operation 1 (Move Tea): the page got its pointerdown on body, not on the element that was to be dragged.',
  ])
})

// Value: protects=an entry that the browser drags by a handle in it is dragged as the page means it, without a sentence about another element; fails_when=the entry counts as another element than its handle; no_claim=libraries with handles of their own
test('a row that is dragged by its handle brings no sentence', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    `<!doctype html><style>li { height: 40px; width: 200px; margin: 8px 0 }</style>
<ul><li id="tea" draggable="true"><span id="handle">=</span> Tea</li><li id="bread">Bread</li></ul><p id="state"></p>
<script>
  const bread = document.querySelector('#bread')
  let held
  document.addEventListener('dragstart', (event) => { held = event.target.id })
  bread.addEventListener('dragover', (event) => event.preventDefault())
  bread.addEventListener('drop', () => { document.querySelector('#state').textContent = 'Bread got ' + held })
</script>`,
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#handle', '#bread'))

  // Assert
  assert.equal(
    await page.read("document.querySelector('#state').textContent"),
    'Bread got tea',
  )
  assert.deepEqual(page.told.notes, [])
})

/** A frame that takes what is dropped on it and draws a menu of its own, and tells the page around it. */
const FRAME = `<iframe id="frame" srcdoc="<body style='height: 100px'><script>
  const tell = (text) => { parent.document.querySelector('#state').textContent = text }
  document.addEventListener('dragover', (event) => event.preventDefault())
  document.addEventListener('drop', () => tell('Dropped in the frame'))
  document.addEventListener('contextmenu', (event) => { event.preventDefault(); tell('Menu of the frame') })
</script>"></iframe>`

for (const { name, action, state, note } of [
  {
    name: 'a drop into a frame',
    action: dragOf('#tea', '#frame'),
    state: 'Dropped in the frame',
    note: 'Operation 1 (Move Tea): the drag was let go over a frame of the page, and Codebook cannot see inside it: what the frame got is not known.',
  },
  {
    name: 'a right click on a frame',
    action: rightClickOn('#frame'),
    state: 'Menu of the frame',
    note: 'Operation 1 (Open the menu): the right button was pressed over a frame of the page, and Codebook cannot see inside it: what the frame got is not known.',
  },
]) {
  // Value: protects=what a frame takes is never told as not accepted or stopped by the page: Codebook says that it cannot see there; fails_when=the sentence guesses what the frame made of it; no_claim=frames of another site
  test(`${name} is told as not seen`, async (context) => {
    // Arrange
    const page = await openGesturePage(
      context,
      shelf('tea.draggable = true', FRAME),
    )
    if (!page) return
    await waitUntil(
      () =>
        page.read(
          "document.querySelector('#frame').contentDocument.readyState === 'complete' && document.querySelector('#frame').contentDocument.body.style.height === '100px'",
        ),
      'the frame to load',
    )

    // Act
    await page.perform(action)

    // Assert
    assert.equal(await page.read('state.textContent'), state)
    assert.deepEqual(page.told.notes, [note])
  })
}

// Value: protects=a list that puts the dragged entry in its new place at once works as by hand, and the learner reads where the drop went; fails_when=the drag is refused because the target made room, or the drop is told as one on the target; no_claim=which place the list takes
test('a list that makes room under the drag gets the drop at that place, and the learner is told', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    `<!doctype html><style>li { height: 30px; margin: 6px 0 }</style>
<ul id="list"><li id="tea" draggable="true">Tea</li><li id="bread">Bread</li><li id="milk">Milk</li></ul>
<script>
  const list = document.querySelector('#list'), tea = document.querySelector('#tea')
  list.addEventListener('dragover', (event) => {
    event.preventDefault()
    const over = event.target.closest('li')
    if (over && over !== tea) over.after(tea)
  })
</script>`,
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#milk'))

  // Assert
  assert.equal(
    await page.read("[...list.children].map((entry) => entry.id).join(' ')"),
    'bread milk tea',
  )
  assert.deepEqual(page.told.notes, [
    'Operation 1 (Move Tea): the drag was let go where its target had stood, and the page got its drop on li#tea, not on the target: the target had moved away from there while the page answered the drag.',
  ])
})

// Value: protects=the browser asks the page once more right before the drop, and lets it go on the element that stood there then: a target that leaves in that moment has got it, and no sentence says otherwise; fails_when=the learner reads of another element; no_claim=pages that move the target earlier
test('a target that moves away in the last dragover still gets the drop', async (context) => {
  // Arrange: the page hears dragover for each of the two moves over the target and a third time for the drop itself.
  const page = await openGesturePage(
    context,
    shelf(`tea.draggable = true
  let count = 0
  document.addEventListener('dragover', (event) => {
    event.preventDefault()
    count += 1
    if (count === 3) bread.style.transform = 'translateX(300px)'
  })
  bread.addEventListener('drop', () => { state.textContent = 'Bread got it after ' + count })`),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Bread got it after 3')
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=two small things that stand close together are dragged too: the way is long enough for the page to take it for a drag; fails_when=a short way never begins the drag; no_claim=overlapping elements
test('a drag over a few pixels still begins and ends on its target', async (context) => {
  // Arrange: two chips of 8 px, their middles 9 px apart.
  const page = await openGesturePage(
    context,
    shelf(`${BROWSER_DRAG}
  for (const [chip, left] of [[tea, 40], [bread, 49]]) chip.style.cssText = 'position: absolute; margin: 0; top: 200px; width: 8px; height: 8px; left: ' + left + 'px'`),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Bread got a cup')
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=what a content script draws in an open shadow root is dragged as anything else; fails_when=its elements are not found there, or the drop is told as one on another element; no_claim=closed roots
test('a drag inside an open shadow root reaches its target', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    `<!doctype html><div id="host"></div><p id="state"></p>
<script>
  const root = document.querySelector('#host').attachShadow({ mode: 'open' })
  root.innerHTML = '<div id="tea" draggable="true" style="width: 120px; height: 40px">Tea</div><div id="bread" style="width: 120px; height: 40px">Bread</div>'
  const bread = root.querySelector('#bread')
  bread.addEventListener('dragover', (event) => event.preventDefault())
  bread.addEventListener('drop', () => { document.querySelector('#state').textContent = 'Bread got it' })
</script>`,
    { allowShadowDom: true },
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread'))

  // Assert
  assert.equal(
    await page.read("document.querySelector('#state').textContent"),
    'Bread got it',
  )
  assert.deepEqual(page.told.notes, [])
})

// Value: protects=a question that the page asks as something is dropped belongs to the drag and is answered as declared; fails_when=the dialog stays open or ends the run as nobody's; no_claim=dialogs of a frame
test('a dialog that opens in drop is answered as the drag declares', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    shelf(`tea.draggable = true
  bread.addEventListener('dragover', (event) => event.preventDefault())
  bread.addEventListener('drop', () => { state.textContent = confirm('Put Tea there?') ? 'Put there' : 'Left' })`),
  )
  if (!page) return

  // Act
  await page.perform(dragOf('#tea', '#bread', 'accept'))

  // Assert
  assert.equal(await page.read('state.textContent'), 'Put there')
  assert.equal(page.executor.lateDialogRefusal(), undefined)
})
