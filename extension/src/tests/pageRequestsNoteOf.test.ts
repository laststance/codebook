import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pageRequestsNoteOf } from '../utils/projectPauseNames'

// Value: protects=AC 9 the replay shows with a moment the sentence its pause's saved fact carried, in the words the chat relayed, for an observed list and for a page Codebook could not observe; fails_when=the sentence is regenerated, dropped, or replaced by the not-recorded sentence for either shape of the fact; no_claim=the Study pane's line (Reader DOM check) and the saved study (studyFormat26.test.ts)
test('a moment whose pause saved a page request fact shows that fact’s own sentence, whether the requests were observed or not observable', () => {
  // Arrange
  const observed = {
    pageRequests: {
      available: true as const,
      sinceOperation: 2,
      requests: [],
      omitted: 0,
      settled: true,
      basis: 'observed' as const,
      sentence:
        "No request of the page to the application was observed between operation 2's input and this pause.",
    },
  }
  const unobservable = {
    pageRequests: {
      available: false as const,
      basis: 'observed' as const,
      sentence:
        "Codebook could not observe the page's requests in this editor (Network domain is not available), so it cannot tell whether the page sent one.",
    },
  }
  // Act
  const notes = [
    pageRequestsNoteOf(observed, 26),
    pageRequestsNoteOf(unobservable, 26),
  ]
  // Assert
  assert.deepEqual(notes, [
    {
      pageRequestsSentence:
        "No request of the page to the application was observed between operation 2's input and this pause.",
    },
    {
      pageRequestsSentence:
        "Codebook could not observe the page's requests in this editor (Network domain is not available), so it cannot tell whether the page sent one.",
    },
  ])
})

// Value: protects=AC 9 and decision D7 in a format 26 study a moment whose pause carried no fact (a pause before the entry load was requested) says that page requests were not recorded there, so an absent fact never reads as "no request was observed"; fails_when=such a moment shows no sentence, another moment's sentence, or one that claims nothing was sent; no_claim=which pauses carry no fact (pageRequestLog.test.ts)
test('a format 26 moment whose pause carried no page request fact says that page requests were not recorded at this moment', () => {
  // Arrange
  const withoutFact = {}
  // Act
  const note = pageRequestsNoteOf(withoutFact, 26)
  // Assert
  assert.deepEqual(note, {
    pageRequestsSentence: 'Page requests were not recorded at this moment.',
  })
})

// Value: protects=AC 9 and decision D7 a study saved in format 25 or lower, which never kept the fact, shows no page request line at any moment instead of claiming that requests were not recorded; fails_when=an older study's moment carries a pageRequestsSentence; no_claim=how an older study is read (studyFormat25.test.ts and earlier)
test('a moment of a study saved in format 25 or lower carries no page request sentence', () => {
  // Arrange
  const withoutFact = {}
  // Act
  const notes = [25, 19, 8, 7, 3].map((version) =>
    pageRequestsNoteOf(withoutFact, version),
  )
  // Assert
  assert.deepEqual(notes, [{}, {}, {}, {}, {}])
})
