import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BASHES, folderWith, runUnderDebugger } from './utils/bashUnderDebugger'

for (const bash of BASHES) {
  // After the last stop the script worked on for a minute and a half while the editor still showed it as paused there (Devin Desktop, 2026-12-25).
  test(
    `${bash.label} tells the editor after each pause that the script runs on, before it prints anything more`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const script = await folderWith({
        'work.sh': [
          '#!/bin/bash',
          'echo one',
          'echo two',
          'sleep 0.2',
          'echo three',
          '',
        ].join('\n'),
      })

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'work.sh',
        breakpoints: { 'work.sh': [2, 3] },
      })
      await script.dispose()

      // Assert
      assert.deepEqual(debugged.told, [
        'stopped 1',
        'continued 1',
        'one\n',
        'stopped 1',
        'continued 1',
        'two\n',
        'three\n',
      ])
    },
  )

  // A step is refused, so the script stands where it stood; the editor must not show it as running.
  test(
    `${bash.label} stays paused for the editor when a step is refused`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const script = await folderWith({
        'nested.sh': [
          '#!/bin/bash',
          'make() {',
          '  echo "made $1"',
          '}',
          'value=$(make 7)',
          'value=$(echo "$(make 8)")',
          '',
        ].join('\n'),
      })
      const refusals: string[] = []

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'nested.sh',
        breakpoints: { 'nested.sh': [3] },
        async onPause(pause) {
          for (const command of ['next', 'stepIn', 'stepOut'])
            await pause.request(command).catch(() => refusals.push(command))
        },
      })
      await script.dispose()

      // Assert
      assert.deepEqual(refusals, [
        'next',
        'stepIn',
        'stepOut',
        'next',
        'stepIn',
        'stepOut',
      ])
      // Each pause is in a subshell of its own depth, and the editor hears that this very thread runs on.
      assert.deepEqual(
        debugged.told.filter((told) => /^(?:stopped|continued) /.test(told)),
        ['stopped 2', 'continued 2', 'stopped 3', 'continued 3'],
      )
    },
  )
}
