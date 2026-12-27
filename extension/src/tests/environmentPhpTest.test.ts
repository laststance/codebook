import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { createEnvironmentWith } from './utils/nodeServerEnvironment'
import { type PhpAnswers, standInPhp } from './utils/standInPhp'

/** The editor's environment on a machine whose only `php` is a stand-in. */
async function environmentWithPhp(
  context: TestContext,
  answers: PhpAnswers = {},
) {
  const php = await standInPhp(() => answers)
  context.after(() => php.dispose())
  const { PATH } = process.env
  process.env.PATH = php.path
  context.after(() => {
    process.env.PATH = PATH
  })
  return createEnvironmentWith(context, { gaps: [] })
}

// Value: protects=codebook_status names whether a PHP test can run here, with the versions a chat needs; fails_when=the php-test readiness is missing, or a repository without PHP reads as ready; no_claim=how the service words the status
test('codebook_status tells whether PHP tests can run in the opened repository', async (context) => {
  // Arrange
  const { environment, directory } = await environmentWithPhp(context)

  // Act
  const without = (await environment.prerequisites()).profiles?.['php-test']
  await writeFile(join(directory, 'composer.json'), '{}')
  const beside = (await environment.prerequisites()).profiles?.['php-test']

  // Assert
  // The environment runs in a realm of its own, so its answers are compared as text.
  assert.equal(
    JSON.stringify(without),
    JSON.stringify({
      ready: false,
      missing: [
        "The repository's root has no composer.json, so Codebook did not look for PHP. A php-test start whose packageRoot is another folder looks for it.",
      ],
      phpToolchain: { hasComposerFile: false },
    }),
  )
  assert.equal(
    JSON.stringify(beside),
    JSON.stringify({
      ready: true,
      missing: [],
      phpToolchain: {
        phpVersion: '8.5.13',
        xdebugVersion: '3.5.3',
        hasComposerFile: true,
      },
    }),
  )
})

// Value: protects=a repository whose packages have a PHP of their own (a `.tool-versions` in `apps/api`) can start a test there; fails_when=a start is refused by what the root's PHP says, or for a missing composer.json in the root; no_claim=what the run's plan finds in the package, which planPhpTestExecution.test.ts shows
test('a start is not refused by the PHP of the repository’s root', async (context) => {
  // Arrange
  const { environment, directory } = await environmentWithPhp(context, {
    installation: { version: 'No version is set for command php' },
  })
  await writeFile(join(directory, 'composer.json'), '{}')

  // Act
  const status = (await environment.prerequisites()).profiles?.['php-test']
  const start = await environment.phpTestStartPrerequisites?.()

  // Assert
  assert.equal(status?.ready, false)
  assert.equal(JSON.stringify(start), '{"ready":true,"missing":[]}')
})
