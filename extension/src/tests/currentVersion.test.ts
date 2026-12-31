import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { API_VERSION } from '../constants'

import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** Reads the README that the VSIX ships. @example await readReadme() // => '# Codebook …' */
async function readReadme(): Promise<string> {
  return await readFile(join(__dirname, '..', '..', 'README.md'), 'utf8')
}

// Value: protects=a learner and a chat read one current API and one current skill version everywhere; fails_when=a release raises one place and forgets another; seam=the constant, the packaged README and the bundled skill; no_claim=what the versions add (the docs tests of each feature hold that)
// This is the one test file that writes the current versions down: raise them here, and no other test has to change.
test('the build and the README name MCP API 1.83 as current', async () => {
  // Arrange
  const readme = await readReadme()
  // Act
  const sentence = readme.match(
    /with \*\*MCP API [\d.]+\*\* \(`codebook_status` reports the installed build\)\. API [\d.]+/,
  )?.[0]
  // Assert
  assert.equal(API_VERSION, '1.83')
  assert.equal(
    sentence,
    'with **MCP API 1.83** (`codebook_status` reports the installed build). API 1.83',
  )
})

// Value: protects=whoever raises the version learns within minutes that the check of the package still expects the old one, which only the gate runs; fails_when=that literal and the constant differ
test('the check of the package expects the MCP API of this build', async () => {
  // Arrange
  const check = await readFile(
    join(__dirname, '..', '..', 'scripts', 'tests', 'package.test.mjs'),
    'utf8',
  )
  // Act
  const expected = /extension\.apiVersion, '([\d.]+)'/.exec(check)?.[1]
  // Assert
  assert.equal(expected, API_VERSION)
})

test('the bundled skill and the README name skill 1.1.32 as current', async () => {
  // Arrange
  const readme = await readReadme()
  const skill = await readBundledSkillFile('SKILL.md')
  // Act
  const update = readme.match(/managed skill updates to \*\*[\d.]+\*\*/)?.[0]
  const metadata = skill.match(/metadata:\n {2}version: "[\d.]+"\n/)?.[0]
  // Assert
  assert.equal(update, 'managed skill updates to **1.1.32**')
  assert.equal(metadata, 'metadata:\n  version: "1.1.32"\n')
})
