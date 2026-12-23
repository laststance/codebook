import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { isAddedWikiSource } from '../utils/isAddedWikiSource'

import { removeTestFolder } from './utils/removeTestFolder'

// Value: protects=a new binary with a code file's name does not call the Wiki outdated for good, since no question can read it; fails_when=a file above 1 MiB is decoded without the strict check, or a large text counts as binary because the looked-at part ends inside a character; no_claim=bytes behind that part
test('a new file above 1 MiB counts as source only when it is UTF-8 text', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-added-')),
  )
  context.after(() => removeTestFolder(root))
  await writeFile(join(root, 'Binary.swift'), Buffer.alloc(1_200_000, 0xff))
  // 1 + 4 × 300,000 bytes: every part whose length is a multiple of four ends inside a character.
  await writeFile(join(root, 'Text.swift'), `a${'😀'.repeat(300_000)}`)

  // Act
  const isBinaryAdded = await isAddedWikiSource(root, 'Binary.swift', [])
  const isTextAdded = await isAddedWikiSource(root, 'Text.swift', [])

  // Assert
  assert.equal(isBinaryAdded, false)
  assert.equal(isTextAdded, true)
})
