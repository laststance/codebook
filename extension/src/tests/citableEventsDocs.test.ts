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
        'every captured stop (with the context its step has to name) and the result',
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

// Protects from: a skill that names the long list first, and from one that names a field an older Codebook does not answer.
test('the skill names citableEvents with its API for every kind of run that it saves, and the README says what it holds', async () => {
  // Arrange
  const skill = [
    await readBundledSkillFile('references/test-extension-script-runs.md'),
    await readBundledSkillFile('references/browser-and-server-runs.md'),
  ]
  const readme = await readPackaged('README.md')

  // Act
  const missing = [
    'rustTest',
    'rustBin',
    'nodeScript',
    'chromeExtension',
    'nodeServer',
  ].filter(
    (block) =>
      !skill
        .join('')
        .includes(
          `Otherwise read \`${block}.historyUri\`: its \`citableEvents\` (from API 1.64 on; before it, only its \`/events\`) list `,
        ),
  )

  // Assert
  assert.deepEqual(missing, [])
  assert.equal(
    skill
      .join('')
      .split(
        'else read `historyUri`, whose `citableEvents` list every stop and the end (`/events` only for output, or before API 1.64)',
      ).length,
    3,
  )
  assert.ok(
    readme.includes(
      'So the chat reads the longer events list only for output it wants to cite.',
    ),
  )
})
