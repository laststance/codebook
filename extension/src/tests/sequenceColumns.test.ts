import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { STUDY_UI_OPTIONS } from '../ui/constants'
import { sequenceColumns } from '../ui/utils/sequenceColumns'

// What a Learning summary leaves its diagram beside its edges and its scroll bar, by the width of the pane.
const DIAGRAM_WIDTHS_PX = { 230: 196, 320: 286, 480: 438 } as const
const limits = STUDY_UI_OPTIONS.sequence.columns
// The names of the approved image: Booking form, createBooking, PostgreSQL, and a fourth participant, Zod schema.
const FORM_PX = 49
const ACTION_PX = 88
const DATABASE_PX = 75
const SCHEMA_PX = 53

// protects=the learner with a narrow side bar who sees every participant at once; fails_when=a diagram of up to four participants is wider than its pane (seen natively at 230 px, where the second one was cut), or a column is so narrow that its name cannot be read.
for (const { pane, participants, needs, columns } of [
  {
    pane: 230,
    participants: 'two',
    needs: [FORM_PX, ACTION_PX],
    columns: [98, 98],
  },
  {
    pane: 230,
    participants: 'three',
    needs: [FORM_PX, ACTION_PX, DATABASE_PX],
    columns: [49, 73, 73],
  },
  {
    pane: 230,
    participants: 'four',
    needs: [FORM_PX, ACTION_PX, SCHEMA_PX, DATABASE_PX],
    columns: [49, 49, 49, 49],
  },
  {
    pane: 320,
    participants: 'two',
    needs: [FORM_PX, ACTION_PX],
    columns: [143, 143],
  },
  {
    pane: 320,
    participants: 'three',
    needs: [FORM_PX, ACTION_PX, DATABASE_PX],
    columns: [95, 95, 95],
  },
  {
    pane: 320,
    participants: 'four',
    needs: [FORM_PX, ACTION_PX, SCHEMA_PX, DATABASE_PX],
    columns: [61, 88, 61, 75],
  },
  {
    pane: 480,
    participants: 'two',
    needs: [FORM_PX, ACTION_PX],
    columns: [219, 219],
  },
  {
    pane: 480,
    participants: 'three',
    needs: [FORM_PX, ACTION_PX, DATABASE_PX],
    columns: [146, 146, 146],
  },
  {
    pane: 480,
    participants: 'four',
    needs: [FORM_PX, ACTION_PX, SCHEMA_PX, DATABASE_PX],
    columns: [109, 109, 109, 109],
  },
] as const)
  test(`${participants} participants of a sequence diagram fit a Learning summary of ${pane} px`, () => {
    // Act
    const shared = sequenceColumns(needs, DIAGRAM_WIDTHS_PX[pane], limits)

    // Assert
    assert.deepEqual(shared, columns)
  })

// protects=the learner of a flow with many parts: they scroll sideways to the later ones, and the first two stand whole beside the edge of the third; fails_when=the columns shrink to a few letters each, or the second participant is cut.
test('six participants keep readable columns in a narrow summary, the first two of them whole', () => {
  // Act
  const shared = sequenceColumns([49, 180, 53, 75, 40, 88], 196, limits)

  // Assert
  assert.deepEqual(shared, [86, 86, 86, 86, 86, 86])
})

// protects=the learner of a wide pane, where many participants need no scrolling; fails_when=a diagram of five participants scrolls although there is room for all of them.
test('five participants whose names have room share a wide summary without scrolling', () => {
  // Act
  const shared = sequenceColumns([49, 88, 53, 75, 40], 438, limits)

  // Assert
  assert.deepEqual(shared, [87, 88, 87, 87, 87])
})

// protects=a pane narrower than any the diagram is laid out for; fails_when=the first two participants do not both stand in it.
test('a summary far below 230 px still shows the first two participants whole', () => {
  // Act
  const shared = sequenceColumns([49, 88, 75], 100, limits)

  // Assert
  assert.deepEqual(shared, [44, 44, 44])
})

// protects=the page of the Learning summary, which runs this function as text; fails_when=it reads a name outside itself, so that the page stops at its first diagram.
test('the columns are computed from the function’s own text alone, as the page runs it', () => {
  // Arrange
  const asInPage: unknown = runInNewContext(
    `(${sequenceColumns.toString()})([49, 88], 196, ${JSON.stringify(limits)}).join()`,
  )

  // Assert
  assert.equal(asInPage, '98,98')
})
