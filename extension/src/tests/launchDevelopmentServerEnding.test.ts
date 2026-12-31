import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { launchDevelopmentServer } from '../utils/launchDevelopmentServer'

/** Launches a Node script as the application's server, and ends it with the test. */
function launch(context: TestContext, script: string) {
  const app = launchDevelopmentServer(
    process.cwd(),
    process.execPath,
    () => undefined,
    false,
    0,
    {
      arguments: ['-e', script],
      environment: { PATH: process.env.PATH },
      name: 'Stub',
    },
  )
  // Ends the whole group, also what a script started and left behind.
  context.after(() => app.close())
  return app
}

for (const { code, says } of [
  { code: 1, says: 'SyntaxError: Unexpected token' },
  // Next 15.5.9 ends so when TypeScript is missing.
  { code: 0, says: 'It looks like you are trying to use TypeScript' },
])
  // Value: protects=the learner reads what the server itself said before it ended, whatever its exit code; fails_when=an exit with code 0 is taken for a server that runs, or the question is answered before the last output is read
  test(`a server that ends with code ${code} is asked for its last words`, async (context) => {
    // Arrange
    const app = launch(
      context,
      `setTimeout(() => { process.stderr.write('${says}\\n'); process.exitCode = ${code} }, 100)`,
    )

    // Act
    const ending = await app.ownEnding(20_000)

    // Assert
    assert.equal(ending?.message, `Application exited: ${code}: ${says}\n`)
  })

// Value: protects=a lost connection to a server that still runs keeps its own words, and the run that asks goes on after the limit; fails_when=a running server is said to have ended, or the question waits for ever
test('a server that still runs has no last words', async (context) => {
  // Arrange
  const app = launch(context, 'setInterval(() => {}, 1000)')

  // Act
  const ending = await app.ownEnding(50)

  // Assert
  assert.equal(ending, undefined)
})

// Value: protects=the learner is told at once why the application ended although a program it started keeps its output open; fails_when=the question waits for that program
test('a program that outlives the server does not hold its last words back', async (context) => {
  // Arrange
  const app = launch(
    context,
    `require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' }); process.stderr.write('No port is free\\n', () => process.exit(1))`,
  )

  // Act
  const ending = await app.ownEnding(20_000)

  // Assert
  assert.equal(ending?.message, 'Application exited: 1: No port is free\n')
})
