import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LaravelServerOutput } from '../laravelServerOutput'
import { PhpRunSecrets } from '../phpRunSecrets'
import { applicationLinesOf } from '../utils/laravelServerLines'

/** What PHP 8.5 wrote with four workers for a page, a picture, a request that failed, and an error of the application. */
const WRITTEN = `[38216] [Mon Dec 28 00:22:50 2026] PHP 8.5.13 Development Server (http://127.0.0.1:58123) started
[38221] [Mon Dec 28 00:22:51 2026] 127.0.0.1:52579 Accepted
[Sun Dec 27 15:22:51 2026] 127.0.0.1:52579 [GET] URI: /orders/create
to stdout
[38221] [Mon Dec 28 00:22:51 2026] from error_log
[38221] [Mon Dec 28 00:22:51 2026] 127.0.0.1:52579 Closing
[38216] [Mon Dec 28 00:22:51 2026] 127.0.0.1:52581 [200]: GET /favicon.ico
[38216] [Mon Dec 28 00:22:51 2026] [::1]:52582 [500]: GET /boom - Uncaught Error: no such table
[Mon Dec  7 00:22:51 2026] 127.0.0.1:52583 Closed without sending a request; it was probably just an unused speculative preconnection
[Mon Dec 28 00:22:51 2026] Failed to listen on 127.0.0.1:58123 (reason: Address already in use)
`

/** The output of a run that knows one password, with what it handed on. */
function output() {
  const secrets = new PhpRunSecrets((text) => text, 'f00dfeed'.repeat(4))
  const handedOn: string[] = []
  return {
    secrets,
    handedOn,
    output: new LaravelServerOutput(secrets.mask, (text) =>
      handedOn.push(text),
    ),
  }
}

// Value: protects=the application's own words are what a failure quotes; fails_when=three lines of the web server for each file of the page push them out, or an error of a request goes with them; no_claim=the words of other versions of PHP
test('what the web server says about its connections is left out, and the application’s lines stay', () => {
  // Act
  const lines = applicationLinesOf(WRITTEN)

  // Assert
  assert.equal(
    lines,
    `to stdout
[38221] [Mon Dec 28 00:22:51 2026] from error_log
[38216] [Mon Dec 28 00:22:51 2026] [::1]:52582 [500]: GET /boom - Uncaught Error: no such table
[Mon Dec 28 00:22:51 2026] Failed to listen on 127.0.0.1:58123 (reason: Address already in use)
`,
  )
})

// Value: protects=a password that PHP writes in two pieces is hidden, and one that the run learns later is hidden in what it quotes; fails_when=a piece of a line is handed on before the rest came, or the last lines are quoted as they were hidden once; no_claim=secrets of a shape nobody knows
test('a secret divided over two pieces is hidden, and one learned later is hidden in the last lines', () => {
  // Arrange
  const { output: written, secrets, handedOn } = output()
  const password = ['hunter2', 'of', 'the', 'shop'].join('-')
  const session = 'c'.repeat(40)
  secrets.add([password])

  // Act
  written.write('stderr', `denied for ${password.slice(0, 9)}`)
  const early = [...handedOn]
  written.write('stderr', `${password.slice(9)}\nsession is ${session}\n`)
  secrets.add([session])
  written.write('stdout', 'no line end')
  written.end()

  // Assert
  assert.deepEqual(early, [])
  assert.deepEqual(handedOn, [
    `denied for [masked]\nsession is ${session}\n`,
    'no line end\n',
  ])
  assert.equal(
    written.tail(),
    'denied for [masked]\nsession is [masked]\nno line end',
  )
})

// Value: protects=memory and the sentence of a failure stay small whatever the application prints; fails_when=a line without an end is kept whole, a part of it is shown that can hold a part of a secret, or more than the last lines are quoted; no_claim=none
test('an endless line is left out with a word for it, and only the last lines are quoted', () => {
  // Arrange
  const { output: written, handedOn } = output()

  // Act
  for (let piece = 0; piece < 5; piece += 1)
    written.write('stdout', 'x '.repeat(20_000))
  written.write('stdout', 'end\nafter\n')
  const afterLong = [...handedOn]
  written.write(
    'stdout',
    Array.from({ length: 30 }, (_, index) => `line ${index}\n`).join(''),
  )

  // Assert
  assert.equal(
    afterLong.join(''),
    '[a line of more than 65536 characters was left out]\nafter\n',
  )
  const quoted = written.tail().split('\n')
  assert.equal(quoted.length, 20)
  assert.equal(quoted[0], 'line 10')
  assert.equal(quoted.at(-1), 'line 29')
})

// Value: protects=the entry page is asked once PHP listens, and not at another program that has the port; fails_when=the word is missed when it comes in pieces, or PHP's failure to listen passes for it; no_claim=none
test('PHP’s own word tells that it listens, also when it comes in pieces', () => {
  // Arrange
  const started = output().output
  const failed = output().output
  const [word = ''] = WRITTEN.split('\n')

  // Act
  started.write('stderr', word.slice(0, 60))
  const early = started.hasServerStarted
  started.write('stderr', `${word.slice(60)}\n`)
  failed.write(
    'stderr',
    '[Mon Dec 28 00:22:51 2026] Failed to listen on 127.0.0.1:58123 (reason: Address already in use)\n',
  )

  // Assert
  assert.equal(early, false)
  assert.equal(started.hasServerStarted, true)
  assert.equal(failed.hasServerStarted, false)
})
