import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { readResource } from '../resources'

import { createHarness } from './helpers'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

const readPackaged = (...path: string[]): Promise<string> =>
  readFile(join(__dirname, '../..', ...path), 'utf8')

// Protects from: a chat that is still sent through every page of a run's output before it may save its explanation.
test('the help of every kind of run sends the chat to citableEvents, and to /events only for output', async () => {
  // Arrange
  const harness = await createHarness()
  try {
    const helps = [
      ['bash-script', 'bashScript', 'every stop and the end'],
      ['php-test', 'phpTest', 'every stop and the end'],
      ['swift-test', 'swiftTest', 'every stop and the end'],
      ['rust-test', 'rustTest', 'every stop and the end'],
      ['rust-bin', 'rustBin', 'every stop and the end'],
      ['node-script', 'nodeScript', 'every stop and the end'],
      [
        'node-server',
        'nodeServer',
        'the request, every stop hit, and the response or request failure',
      ],
      [
        'chrome-extension',
        'chromeExtension',
        'every captured stop (with the context its step has to name), every operation (with its number, kind and title) and the result',
      ],
      ['node-test', 'nodeTest', 'every stop and the result'],
    ] as const

    // Act
    const missing = []
    for (const [help, block, listed] of helps) {
      const resource = await readResource(
        harness.service,
        `codebook://help/${help}/all`,
      )
      const sentence = `Read ${block}.historyUri: its citableEvents (since API 1.64) list ${listed}, each with the sequence a step cites and a stop also with its sourceHash. Read /events at the same address only for output you want to cite.`
      if (!('text' in resource) || !resource.text.includes(sentence))
        missing.push(help)
    }

    // Assert
    assert.deepEqual(missing, [])
  } finally {
    await harness.close()
  }
})

// Protects from: a skill that sends a chat to the long list of events, or names a field an older Codebook does not answer without saying so.
test('both run references of the skill name citableEvents with its API and /events for output, and the README says what it holds', async () => {
  // Arrange
  const references = [
    'references/test-extension-script-runs.md',
    'references/browser-and-server-runs.md',
  ] as const
  const readme = await readPackaged('README.md')

  // Act
  const lacking: string[] = []
  for (const reference of references) {
    const text = await readBundledSkillFile(reference)
    if (!/`citableEvents`[^\n]*from API 1\.64 on[^\n]*`\/events`/.test(text))
      lacking.push(reference)
  }

  // Assert
  assert.deepEqual(lacking, [])
  assert.ok(
    readme.includes(
      'So the chat reads the longer events list only for output it wants to cite.',
    ),
  )
})
