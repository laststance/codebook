import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'

import type { ExtensionExecutorInput } from '../chromeExtensionActionExecutor'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeGestureFindings } from '../utils/describeGestureFindings'
import type { GestureEvent } from '../utils/watchGestureInPage'

import {
  fakeExtensionSurface,
  type SurfaceAnswers,
} from './utils/fakeExtensionSurface'
import {
  dragOf,
  failureOf,
  gestureExecutor,
  openPause,
  rightClickOn,
} from './utils/gestureHarness'

const SURFACE_SESSION = 'surface-session'

/** What a drag of the browser sends, input by input. */
const BROWSER_DRAG_INPUTS = [
  'mouseMoved',
  'mousePressed',
  'mouseMoved',
  'mouseMoved',
  'mouseMoved',
  'mouseMoved',
  'mouseMoved',
  'dragEnter',
  'dragOver',
  'dragOver',
  'drop',
]

/** The data of a made-up drag, as Chrome hands it over. */
const DRAG_DATA = {
  items: [{ mimeType: 'text/plain', data: 'a cup of tea' }],
  dragOperationsMask: 19,
}

const eventOn = (
  name: string,
  on: 'start' | 'target' | 'other',
  element = 'li#tea',
  isPrevented = false,
): GestureEvent => ({
  name,
  isOnStart: on === 'start',
  isOnTarget: on === 'target',
  isPrevented,
  element,
})

/** A surface on which a drag can be made, and what its page says of the events it got. */
type FakePage = {
  /** What the watch knows after the first moves. */
  eventsAfterLift?: GestureEvent[]
  /** What it knows at the end; a function may throw, as a page that is gone does. */
  eventsAtEnd?: () => GestureEvent[]
  /** Runs after each input was answered, with its number and kind. */
  afterInput?: (count: number, type: string) => void
  /** Refuses the input of this number, as a page that is gone does. */
  goneAtInput?: number
}

/** Builds an executor over a fake page; the fake answers what the scripts of a gesture ask. */
function gestureOver(
  page: FakePage = {},
  more: Partial<ExtensionExecutorInput> = {},
) {
  const scriptAnswers: [string, () => unknown][] = [
    [
      'not-seen-at-once',
      () => ({ ready: true, start: { x: 80, y: 40 }, end: { x: 80, y: 140 } }),
    ],
    ['element-has-no-size', () => ({ ready: true, x: 80, y: 40 })],
    ['this.read()', () => page.eventsAfterLift ?? []],
    ['this.targetPlace(', () => 'there'],
    ['this.end()', () => page.eventsAtEnd?.() ?? []],
  ]
  let count = 0
  const input = async (params: Record<string, unknown>) => {
    count += 1
    if (count === page.goneAtInput)
      throw new Error('Session with given id not found.')
    page.afterInput?.(count, String(params.type))
    return {}
  }
  const answers: SurfaceAnswers = {
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.callFunctionOn': (params) => {
      const script = String(params.functionDeclaration)
      if (script.includes('composedPath'))
        return { result: { objectId: 'watch' } }
      const answer = scriptAnswers.find(([mark]) => script.includes(mark))
      return { result: { value: answer?.[1]() } }
    },
    'Input.dispatchMouseEvent': input,
    'Input.dispatchDragEvent': input,
  }
  const surface = fakeExtensionSurface(answers)
  return { surface, ...gestureExecutor(surface.connection, more) }
}

/** A page whose own drag begins at the third move, with Chrome's data right behind it. */
function browserDragPage(page: FakePage = {}): FakePage {
  return {
    eventsAfterLift: [
      eventOn('dragstart', 'start'),
      eventOn('dragend', 'start'),
    ],
    eventsAtEnd: () => [
      eventOn('dragstart', 'start'),
      eventOn('drop', 'target'),
      eventOn('dragend', 'start'),
    ],
    ...page,
  }
}

/** Runs one drag of the browser over a fake page to its end or its failure. */
function browserDrag(
  page: FakePage = {},
  more: Partial<ExtensionExecutorInput> = {},
) {
  const gesture: ReturnType<typeof gestureOver> = gestureOver(
    browserDragPage({
      ...page,
      afterInput(count, type) {
        if (count === 4)
          gesture.surface.emit(
            'Input.dragIntercepted',
            { data: DRAG_DATA },
            SURFACE_SESSION,
          )
        page.afterInput?.(count, type)
      },
    }),
    more,
  )
  const perform = async (): Promise<void> =>
    (await gesture.executor.run(dragOf('#tea', '#bread'))).completed
  return { ...gesture, perform }
}

// Value: protects=the page gets its own data whole, with what may be done with it, and nobody else ever reads it; fails_when=a field is lost, or the data stands in the journal or in a sentence; no_claim=the picture that the browser draws of the drag
test('a drag hands the page the whole data of its own drag and keeps it nowhere', async () => {
  // Arrange
  const journal: unknown[] = []
  const drag = browserDrag(
    {},
    { record: (type, detail) => journal.push([type, detail]) },
  )

  // Act
  await drag.perform()

  // Assert
  assert.deepEqual(
    drag.surface.sent
      .filter(({ method }) => method === 'Input.dispatchDragEvent')
      .map(({ params }) => params),
    ['dragEnter', 'dragOver', 'dragOver', 'drop'].map((type) => ({
      type,
      x: 80,
      y: 140,
      data: {
        items: [{ mimeType: 'text/plain', data: 'a cup of tea' }],
        dragOperationsMask: 19,
      },
    })),
  )
  assert.deepEqual(drag.told, {
    notes: [],
    begun: [1],
    inputs: BROWSER_DRAG_INPUTS,
  })
  assert.deepEqual(journal, [])
})

// Value: protects=what stands at a stop of the worker or the server is the state of that moment: no input reaches the page while any part of the run is paused, also when the page has answered already; fails_when=the next input is sent under the pause; no_claim=a stop that comes in the very moment of an input
test('no input of a drag is sent while another part of the run is paused', async () => {
  // Arrange: a stop of the worker comes right after every input that the page answered.
  const heldAt: string[][] = []
  const drag = browserDrag({
    afterInput() {
      const pause = openPause(drag.pauses, 'worker-session')
      const sent = [...drag.told.inputs]
      void turn()
        .then(() => turn())
        .then(() => {
          heldAt.push(drag.told.inputs.slice(sent.length))
          drag.pauses.close(pause.sessionId)
        })
    },
  })

  // Act
  await drag.perform()

  // Assert
  assert.deepEqual(drag.told.inputs, BROWSER_DRAG_INPUTS)
  assert.deepEqual(
    heldAt,
    BROWSER_DRAG_INPUTS.map(() => []),
  )
})

// Value: protects=the same for a right click: its press waits behind a stop of the worker that opened while the element was looked for; fails_when=the press is sent under the pause; no_claim=a stop that comes in the very moment of the press
test('a right click presses nothing while another part of the run is paused', async () => {
  // Arrange: the worker stops while the page is asked where the element stands.
  const gesture = gestureOver()
  const pause = openPause(gesture.pauses, 'worker-session')

  // Act
  const performed = gesture.executor.run({
    index: 1,
    title: 'Open the menu',
    kind: 'contextmenu',
    selector: '#tea',
    inputs: [],
  })
  await waitUntil(
    () =>
      gesture.surface.sent.some(({ params }) =>
        String(params.functionDeclaration).includes('composedPath'),
      ),
    'the watch to stand in the page',
  )
  for (let turns = 0; turns < 5; turns += 1) await turn()
  const sentWhilePaused = [...gesture.told.inputs]
  gesture.pauses.close(pause.sessionId)
  await (
    await performed
  ).completed

  // Assert
  assert.deepEqual(sentWhilePaused, [])
  assert.deepEqual(gesture.told.inputs, ['mousePressed', 'mouseReleased'])
})

for (const [index, type] of BROWSER_DRAG_INPUTS.slice(0, -1).entries()) {
  // Value: protects=a Stop in the middle of a drag sends nothing more, so nothing is dropped behind it, and nobody reads the drag as done; fails_when=another input follows, or no sentence says that it did not end; no_claim=the end of the browser
  test(`a stop after input ${index + 1} (${type}) of a drag sends no further one`, async () => {
    // Arrange
    let isStopped = false
    const drag = browserDrag(
      {
        afterInput(count) {
          isStopped = count === index + 1
        },
      },
      {
        assertActionCurrent: () => {
          if (isStopped)
            throw new StudyError('RUNTIME_FAILED', 'The extension run ended.')
        },
      },
    )

    // Act
    const failure = await failureOf(drag.perform())

    // Assert
    assert.equal(failure.message, 'The extension run ended.')
    assert.deepEqual(drag.told.inputs, BROWSER_DRAG_INPUTS.slice(0, index + 1))
    assert.deepEqual(drag.told.notes, [
      'Operation 1 (Move Tea) did not end: the page got only the first part of it.',
    ])
  })
}

// Value: protects=the end of the run lets a drag go that waits behind a stop, without another input; fails_when=the action hangs for ever, or drops after the end; no_claim=how the run ends
test('a drag that waits behind a stop ends with the run and sends nothing more', async () => {
  // Arrange
  const drag = browserDrag({
    afterInput(count) {
      if (count === 2) openPause(drag.pauses, 'worker-session')
    },
  })
  const receipt = await drag.executor.run(dragOf('#tea', '#bread'))

  // Act
  drag.executor.dispose()
  await failureOf(receipt.completed)

  // Assert
  assert.equal(receipt.outcome, 'paused')
  assert.deepEqual(drag.told.inputs, ['mouseMoved', 'mousePressed'])
  assert.equal(drag.told.notes.length, 1)
})

// Value: protects=a popup that closes while something is dragged in it ends the action as unknown, by its own name, and never as done; fails_when=the failure speaks of a click, or no sentence says that the drag did not end; no_claim=why a popup closes
test('a popup that closes in the middle of a drag leaves it as not ended', async () => {
  // Arrange
  const drag = browserDrag({ goneAtInput: 9 })

  // Act
  const failure = await failureOf(drag.perform())

  // Assert
  assert.equal(failure.code, 'CLICK_OUTCOME_UNKNOWN')
  assert.equal(
    failure.message,
    "The drag's outcome is unknown; the extension may have reacted.",
  )
  assert.deepEqual(drag.told.notes, [
    'Operation 1 (Move Tea) did not end: the page got only the first part of it.',
  ])
})

// Value: protects=a page that is gone right after the last input is not said to have got it, and the action has ended; fails_when=the drag fails, or its answer says nothing; no_claim=what the page did
test('a page that is gone after the drop is told as not seen', async () => {
  // Arrange
  const drag = browserDrag({
    eventsAtEnd: () => {
      throw new Error('Cannot find context with specified id')
    },
  })

  // Act
  await drag.perform()

  // Assert
  assert.deepEqual(drag.told.notes, [
    'Operation 1 (Move Tea) was sent whole, but Codebook could not see what the page got of it: the page changed or stopped answering meanwhile.',
  ])
})

// Value: protects=a drag that the page began and the browser does not hand over ends before anything is let go; fails_when=Codebook goes on with the pointer over a drag of the browser; no_claim=why the browser does not
test('a drag whose data never comes ends as a partial one', async () => {
  // Arrange
  const gesture = gestureOver({
    eventsAfterLift: [eventOn('dragstart', 'start')],
  })

  // Act
  const receipt = await gesture.executor.run(dragOf('#tea', '#bread')).then(
    ({ completed }) => failureOf(completed),
    (error: StudyError) => error,
  )

  // Assert
  assert.equal(receipt.code, 'INPUT_PARTIAL')
  assert.equal(receipt.details?.reason, 'drag-data-missing')
  assert.deepEqual(gesture.told.inputs, BROWSER_DRAG_INPUTS.slice(0, 7))
})

// Value: protects=the two ways of a drag are never mixed: a drag of the browser that begins late ends the action before the button is let go; fails_when=a release or a drop follows; no_claim=pages that begin one so late
test('a drag of the browser that begins on the way of the pointer ends the action', async () => {
  // Arrange
  const gesture: ReturnType<typeof gestureOver> = gestureOver({
    afterInput(count) {
      if (count === 9)
        gesture.surface.emit(
          'Input.dragIntercepted',
          { data: DRAG_DATA },
          SURFACE_SESSION,
        )
    },
  })

  // Act
  const failure = await failureOf(
    gesture.executor
      .run(dragOf('#tea', '#bread'))
      .then(({ completed }) => completed),
  )

  // Assert
  assert.equal(failure.details?.reason, 'drag-began-late')
  assert.deepEqual(gesture.told.inputs, [
    ...BROWSER_DRAG_INPUTS.slice(0, 7),
    'mouseMoved',
    'mouseMoved',
  ])
})

// Value: protects=a drag in another page of the browser never decides the way of this one; fails_when=its data is taken for the run's; no_claim=several drags in one page
test('a drag that another page begins does not change the way of the pointer', async () => {
  // Arrange
  const gesture: ReturnType<typeof gestureOver> = gestureOver({
    eventsAtEnd: () => [eventOn('pointerup', 'target')],
    afterInput(count) {
      if (count === 3)
        gesture.surface.emit(
          'Input.dragIntercepted',
          { data: DRAG_DATA },
          'another-session',
        )
    },
  })

  // Act
  await (
    await gesture.executor.run(dragOf('#tea', '#bread'))
  ).completed

  // Assert
  assert.equal(gesture.told.inputs.at(-1), 'mouseReleased')
  assert.deepEqual(gesture.told.notes, [])
})

// Value: protects=a name on the page that holds what the learner typed, or a very long one, never stands in a sentence; fails_when=the value or the whole name is shown; no_claim=the names that the chat declares
test('the element that got a right click is named without hidden values and within a bound', async () => {
  // Arrange
  const gesture = gestureOver(
    {
      eventsAtEnd: () => [
        eventOn('contextmenu', 'other', `li#plum-jam-${'x'.repeat(200)}`),
      ],
    },
    { maskKnown: (text) => text.replaceAll('plum-jam', '[masked]') },
  )

  // Act
  await (
    await gesture.executor.run(rightClickOn('#tea'))
  ).completed

  // Assert
  assert.deepEqual(gesture.told.notes, [
    `Operation 1 (Open the menu): the right click went to li#[masked]-${'x'.repeat(68)}…, not to the declared element.`,
  ])
})

// Value: protects=a selector without an element refuses the drag before the page got anything, and names the end that is missing; fails_when=the other end is named, or an input is sent; no_claim=real pages
test('a drag to an element that is not there is refused with its selector', async () => {
  // Arrange
  const surface = fakeExtensionSurface({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': ({ expression }) => ({
      result: String(expression).includes('#bread')
        ? { type: 'undefined' }
        : { subtype: 'node', objectId: 'tea' },
    }),
  })
  const { executor, told } = gestureExecutor(surface.connection)

  // Act
  const failure = await failureOf(executor.run(dragOf('#tea', '#bread')))

  // Assert
  assert.equal(failure.code, 'SELECTOR_NOT_FOUND')
  assert.equal(
    failure.message,
    'No element matches #bread in the extension surface.',
  )
  assert.deepEqual(told, { notes: [], begun: [], inputs: [] })
})

// Value: protects=a release that the dragged entry or a preview gets over the target is the page's own way, and one somewhere else is told; fails_when=a list with a held pointer brings a sentence, or a target that went away brings none; no_claim=drags of the browser
test('the release of a pointer drag is judged by where the target lies', () => {
  // Arrange
  const notesOf = (event: GestureEvent, targetPlace: 'there' | 'moved') =>
    describeGestureFindings(
      'Operation 2 (Move Tea)',
      { events: [event], endsWith: 'pointerup', targetPlace },
      ({ element }) => element,
    )

  // Act
  const held = notesOf(eventOn('pointerup', 'start'), 'there')
  const underPreview = notesOf(
    eventOn('pointerup', 'other', 'div.preview'),
    'there',
  )
  const elsewhere = notesOf(eventOn('pointerup', 'other', 'li#milk'), 'moved')

  // Assert
  assert.equal(held, undefined)
  assert.equal(underPreview, undefined)
  assert.equal(
    elsewhere,
    'Operation 2 (Move Tea): the drag was let go where its target had stood, and the page got its pointerup on li#milk, not on the target: the target had moved away from there while the page answered the drag.',
  )
})
