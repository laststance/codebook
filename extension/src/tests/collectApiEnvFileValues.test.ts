import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { collectApiEnvFileValues } from '../utils/collectApiEnvFileValues'

import { removeTestFolder } from './utils/removeTestFolder'

// Value: protects=one oversized env file does not leave the readable .env of the same folder unmasked; fails_when=an oversized .env.local drops the values of .env; no_claim=the size of the bound itself
test('a readable .env is still masked when an oversized .env.local sits beside it', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'api-env-'))
  context.after(() => removeTestFolder(root))
  await writeFile(join(root, '.env'), 'DB_PASSWORD=placeholder-db-value\n')
  await writeFile(join(root, '.env.local'), `BIG=${'x'.repeat(2_000_000)}\n`)
  // Act
  const values = await collectApiEnvFileValues([root])
  // Assert
  assert.deepEqual(values, ['placeholder-db-value'])
})

// Value: protects=a value written as a reference and its expanded form are both masked; fails_when=the raw value of a reference is not collected; no_claim=expansion semantics
test('a raw value and its expanded form are both collected', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'api-env-'))
  context.after(() => removeTestFolder(root))
  await writeFile(
    join(root, '.env'),
    'BASE=placeholder-base\nURL=${BASE}/path-suffix\n',
  )
  // Act
  const values = await collectApiEnvFileValues([root])
  // Assert
  assert.deepEqual(values.sort(), [
    '${BASE}/path-suffix',
    'placeholder-base',
    'placeholder-base/path-suffix',
  ])
})

// Protects from: every "development" of a server's output and values reading `[masked]`, because the env file names the mode.
test('the mode an env file names is no secret and is not collected', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'api-env-'))
  context.after(() => removeTestFolder(root))
  await writeFile(
    join(root, '.env'),
    'NODE_ENV=development\nDB_PASSWORD=placeholder-db-value\n',
  )
  // Act
  const values = await collectApiEnvFileValues([root])
  // Assert
  assert.deepEqual(values, ['placeholder-db-value'])
})

// Value: protects=a short password or PIN of the server's settings is hidden like a long one; fails_when=the bound for ordinary words also holds for a variable that names a credential; no_claim=a credential under a name that does not say so
test('a short value is collected when its name says that it is a credential', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'api-env-'))
  context.after(() => removeTestFolder(root))
  await writeFile(
    join(root, '.env'),
    [
      ['DB_PASSWORD', 'p4ss!'],
      ['LOGIN_PIN', '7631'],
      ['LOG_LEVEL', 'info'],
      ['PORT', '4100'],
      ['API_TOKEN', 'abc'],
    ]
      .map((entry) => entry.join('='))
      .join('\n'),
  )
  // Act
  const values = await collectApiEnvFileValues([root])
  // Assert
  assert.deepEqual(values, ['p4ss!', '7631'])
})
