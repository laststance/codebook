import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { isAddedWikiSource } from '../utils/isAddedWikiSource'
import { wikiSourceExtensionsOf } from '../utils/wikiSourceExtensionsOf'

import { removeTestFolder } from './utils/removeTestFolder'

const KNOWN_CODE = wikiSourceExtensionsOf([])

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
  const isBinaryAdded = await isAddedWikiSource(
    root,
    'Binary.swift',
    [],
    KNOWN_CODE,
  )
  const isTextAdded = await isAddedWikiSource(
    root,
    'Text.swift',
    [],
    KNOWN_CODE,
  )

  // Assert
  assert.equal(isBinaryAdded, false)
  assert.equal(isTextAdded, true)
})

// Value: protects=the reader and the publisher judge a large file alike; fails_when=the bytes right behind the first 1 MiB are looked at, so a file whose looked-at part is text counts as binary in one of them
test('a NUL right behind the first 1 MiB does not make a new file binary', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-added-')),
  )
  context.after(() => removeTestFolder(root))
  await writeFile(
    join(root, 'Large.swift'),
    Buffer.concat([Buffer.alloc(1_048_576, 'a'), Buffer.from([0])]),
  )

  // Act
  const isAdded = await isAddedWikiSource(root, 'Large.swift', [], KNOWN_CODE)

  // Assert
  assert.equal(isAdded, true)
})
