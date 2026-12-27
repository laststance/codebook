import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dbgpUriOf, pathOfDbgpUri } from '../utils/dbgpFileUri'
import { readDbgpMessage } from '../utils/readDbgpMessage'

// Value: protects=what PHP says in a message is read whole: attributes with quotes and Japanese names, nested elements, texts with markup in CDATA; fails_when=an attribute, an element or a character is lost or left encoded; no_claim=what the answer means.
test('a message of Xdebug is read with its attributes, elements and texts', () => {
  // Arrange
  const xml =
    '<?xml version="1.0" encoding="iso-8859-1"?>\n<response xmlns:xdebug="https://xdebug.org/dbgp/xdebug" command="eval" transaction_id="7"><property type="string" name="&quot;合計&quot; &lt;&#65;&#x42;&gt;"><![CDATA[a <b> & ]] c]]></property><xdebug:message lineno="4"/></response>'

  // Act
  const message = readDbgpMessage(xml)

  // Assert
  assert.deepEqual(message, {
    name: 'response',
    attributes: {
      'xmlns:xdebug': 'https://xdebug.org/dbgp/xdebug',
      command: 'eval',
      transaction_id: '7',
    },
    children: [
      {
        name: 'property',
        attributes: { type: 'string', name: '"合計" <AB>' },
        children: [],
        text: 'a <b> & ]] c',
      },
      {
        name: 'xdebug:message',
        attributes: { lineno: '4' },
        children: [],
        text: '',
      },
    ],
    text: '',
  })
})

// Value: protects=the name of an anonymous class, which holds a NUL byte, is read; fails_when=the reader refuses or drops the reference; no_claim=how the frame is shown (phpFrames.test.ts).
test('a NUL byte in a name of PHP is read', () => {
  // Act
  const { attributes } = readDbgpMessage(
    '<stack where="class@anonymous&#0;/shop/a.php:3$0-&gt;run"/>',
  )

  // Assert
  assert.equal(attributes.where, 'class@anonymous\0/shop/a.php:3$0->run')
})

// Value: protects=a message Codebook cannot read is refused, so nothing is shown from a guess; fails_when=one of these gives an element; no_claim=what the connection does then (dbgpConnection.test.ts).
for (const [what, xml] of [
  ['is empty', ''],
  ['breaks off inside an element', '<response><property></response>'],
  ['breaks off inside CDATA', '<response><![CDATA[abc</response>'],
  ['is never closed', '<response>'],
  ['closes what is not open', '</response>'],
  ['holds two elements', '<init/><init/>'],
  ['stands beside a text', '<init/>x'],
  ['holds a DTD', '<!DOCTYPE a [<!ENTITY b "c">]><init/>'],
  ['uses a reference of a DTD', '<init a="&b;"/>'],
  ['holds a bare ampersand', '<init a="a & b"/>'],
  ['names a character that is none', '<init a="&#x110000;"/>'],
  ['has an attribute without quotes', '<init a=b/>'],
] as const)
  test(`a message that ${what} is refused`, () => {
    assert.throws(() => readDbgpMessage(xml), /^Error: A DBGp message /)
  })

// Value: protects=a file in a folder with a space, #, %, a quote or Japanese letters is the same file for Xdebug and the editor; fails_when=its path comes back changed, or a character that ends a URL's path is not encoded; no_claim=that PHP finds the file (phpDebugServer.test.ts with real PHP).
test('a path with odd characters comes back from its address', () => {
  // Arrange
  const path = "/shop/odd 開発 #1 (a+b) 100%'s/Cart.php"

  // Act
  const uri = dbgpUriOf(path)

  // Assert
  assert.equal(
    uri,
    "file:///shop/odd%20%E9%96%8B%E7%99%BA%20%231%20(a%2Bb)%20100%25's/Cart.php",
  )
  assert.equal(pathOfDbgpUri(uri), path)
})

// Value: protects=code without a file is told apart from a file; fails_when=an eval, or a name that is no text, reads as a path; no_claim=nothing about files that do not exist.
test('code without a file has no path', () => {
  assert.equal(pathOfDbgpUri('dbgp://1'), undefined)
  assert.equal(pathOfDbgpUri('xdebug://debug-eval'), undefined)
  assert.equal(pathOfDbgpUri('file:///shop/%FF.php'), undefined)
})
