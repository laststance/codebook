import assert from 'node:assert/strict'
import { test } from 'node:test'

import { frameDocumentOf } from '../utils/frameDocumentOf'
import { isSameFrameDocument } from '../utils/isSameFrameDocument'
import { navigatedDocumentOf } from '../utils/navigatedDocumentOf'

// Value: protects=Cycle 0170 /gstack-ship pass 2: a server stop's paint read counts only when every later read names the main frame's document noted when the server paused, so the comparison needs the same frame and the same loader, and an unknown document matches nothing; fails_when=a read with another loader or another frame, or a missing read or missing pause document, compares as the same document; no_claim=which reads the run takes (stopImageUnavailable tests)
test('a frame read names the pause document only with the same frame and the same loader', () => {
  // Arrange
  const atPause = { frameId: 'main', loaderId: 'loader-1' }
  // Act and Assert
  assert.equal(
    isSameFrameDocument({ frameId: 'main', loaderId: 'loader-1' }, atPause),
    true,
  )
  assert.equal(
    isSameFrameDocument({ frameId: 'main', loaderId: 'loader-2' }, atPause),
    false,
  )
  assert.equal(
    isSameFrameDocument({ frameId: 'child', loaderId: 'loader-1' }, atPause),
    false,
  )
  assert.equal(isSameFrameDocument(undefined, atPause), false)
  assert.equal(
    isSameFrameDocument({ frameId: 'main', loaderId: 'loader-1' }, undefined),
    false,
  )
})

// Value: protects=Cycle 0170 /gstack-ship pass 2: a commit or a frame tree that names no loader leaves the main frame's document unknown, so no pause is bound to it and its image stays failed; fails_when=a frame without a loader or without an id gives a document, or a frame with both gives another one; no_claim=when Chrome omits the loader
test('a frame report gives a document only when it names the frame and its loader', () => {
  // Act and Assert
  assert.deepEqual(frameDocumentOf({ id: 'main', loaderId: 'loader-1' }), {
    frameId: 'main',
    loaderId: 'loader-1',
  })
  assert.equal(frameDocumentOf({ id: 'main' }), undefined)
  assert.equal(frameDocumentOf({ id: '', loaderId: 'loader-1' }), undefined)
  assert.equal(frameDocumentOf(undefined), undefined)
})

// Value: protects=Cycle 0170 /gstack-ship pass 3 (Cursor run d79bd917): the entry load's pause is bound to the document its own Page.navigate answer names, so only an answer that names the frame and the new loader of a navigation that committed gives a document; a failed navigation, a download, and the incomplete answers a debugger's proxy can send give none, and the image stays failed; fails_when=an answer with errorText or isDownload, or without a frame id or a loader, or no answer at all, gives a document, or a whole answer gives another one; no_claim=when Chrome answers Page.navigate
test('a navigation answer gives the committed document only when it names the frame and the loader of a navigation that committed', () => {
  // Act and Assert
  assert.deepEqual(
    navigatedDocumentOf({ frameId: 'main', loaderId: 'loader-1' }),
    {
      frameId: 'main',
      loaderId: 'loader-1',
    },
  )
  assert.equal(
    navigatedDocumentOf({
      frameId: 'main',
      loaderId: 'loader-1',
      errorText: 'net::ERR_ABORTED',
    }),
    undefined,
  )
  assert.equal(
    navigatedDocumentOf({
      frameId: 'main',
      loaderId: 'loader-1',
      isDownload: true,
    }),
    undefined,
  )
  assert.equal(navigatedDocumentOf({ frameId: 'main' }), undefined)
  assert.equal(navigatedDocumentOf({ loaderId: 'loader-1' }), undefined)
  assert.equal(navigatedDocumentOf({}), undefined)
  assert.equal(navigatedDocumentOf(undefined), undefined)
})
