import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test, type TestContext } from 'node:test'

import { isProcessGroupGone } from '../utils/isProcessGroupGone'

import {
  BASHES,
  type DebuggedResult,
  folderWith,
  runUnderDebugger,
} from './utils/bashUnderDebugger'

/** What a script left behind when the learner pressed Stop at its first pause. */
type StoppedScript = DebuggedResult & {
  /** Whether a file of the script's folder is there after the end. */
  left(name: string): boolean
}

/** Runs `run.sh` to its breakpoint and presses Stop there. */
async function stopAt(
  context: TestContext,
  bash: string,
  lines: string[],
  line: number,
): Promise<StoppedScript> {
  const repository = await folderWith({ 'run.sh': [...lines, ''].join('\n') })
  context.after(() => repository.dispose())
  const run = await runUnderDebugger({
    bash,
    folder: repository.folder,
    script: 'run.sh',
    breakpoints: { 'run.sh': [line] },
    onPause: async () => 'terminate',
  })
  return { ...run, left: (name) => existsSync(repository.at(name)) }
}

/**
 * The shells a script starts beside its own, each running `part`, which pauses. The script itself starts nothing more while they pause: a process
 * that Bash is just starting at the very moment of the signal can miss it, or run the script's `EXIT` trap a second time (Bash 3.2).
 */
const PLACES = [
  {
    where: 'a <( … ) that a loop reads',
    line: 'while read -r row; do echo "$row"; done < <(part)',
  },
  {
    where: 'a <( … ) that started a program of its own in the background',
    line: 'read -r row < <(sleep 1 & part)',
  },
  {
    where: 'a >( … ) that the script does not wait for',
    line: 'echo row > >(part); for ((n = 0; n < 50000; n++)); do :; done',
  },
  {
    where: 'a $( … ) inside a <( … )',
    line: 'read -r row < <(echo "$(part)")',
  },
  { where: 'a $( … )', line: 'text=$(part)' },
  { where: 'a part of a pipeline', line: 'sleep 1 | part' },
  { where: 'a background job', line: 'part & wait' },
]

for (const bash of BASHES) {
  for (const { where, line } of PLACES)
    // In Bash 3.2 a <( … ) looks like the script's own shell. Stop ended only that one: the script ran on, wrote its files and ended with exit code 0.
    test(
      `${bash.label}: Stop at a pause in ${where} ends the script there, with its cleanup and all it started`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await stopAt(
          context,
          bash.path,
          [
            '#!/bin/bash',
            'mkdir scratch',
            "trap 'rm -r scratch; echo cleaned' EXIT",
            'part() {',
            '  echo row',
            '}',
            line,
            'touch after-the-stop',
          ],
          5,
        )

        // Assert
        assert.deepEqual(run.stops, ['part run.sh:5 in a subshell'])
        assert.equal(run.left('after-the-stop'), false)
        assert.equal(run.left('scratch'), false)
        assert.equal(run.stdout, 'cleaned\n')
        assert.equal(run.exitCode, 143)
        assert.equal(run.end?.wasAskedToEnd, true)
        assert.equal(run.wasKilled, false)
        assert.equal(isProcessGroupGone(run.server.pid ?? 0), true)
      },
    )

  // The debugger asks Codebook about such commands. It was told to end the script there, in the middle of the script's own cleanup.
  for (const { signal, exitCode } of [
    { signal: 'EXIT', exitCode: 143 },
    { signal: 'TERM', exitCode: 7 },
  ])
    test(
      `${bash.label}: a handler for ${signal} that runs because of a Stop comes to its end, whatever its commands are`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await stopAt(
          context,
          bash.path,
          [
            '#!/bin/bash',
            'mkdir scratch',
            'part() {',
            '  echo row',
            '}',
            'clean() {',
            '  local folder; folder=$(printf scratch)',
            '  . ./missing.sh 2>/dev/null',
            '  "rm" -r "$folder"',
            '  echo "cleaned"',
            '  exit 7',
            '}',
            `trap clean ${signal}`,
            'text=$(part)',
            'touch after-the-stop',
          ],
          4,
        )

        // Assert
        assert.equal(run.left('scratch'), false)
        assert.equal(run.stdout, 'cleaned\n')
        assert.equal(run.left('after-the-stop'), false)
        assert.equal(run.exitCode, exitCode)
        assert.equal(run.wasKilled, false)
      },
    )

  // SIGTERM came after three seconds and cut the trap, while the run said nothing of it: the scratch folder stayed.
  test(
    `${bash.label}: an EXIT trap that takes more than three seconds after a Stop comes to its end`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await stopAt(
        context,
        bash.path,
        [
          '#!/bin/bash',
          'mkdir scratch',
          "trap 'for n in 1 2 3 4 5 6 7; do sleep 0.5; done; rm -r scratch; echo cleaned' EXIT",
          'echo never',
        ],
        4,
      )

      // Assert
      assert.equal(run.left('scratch'), false)
      assert.equal(run.stdout, 'cleaned\n')
      assert.equal(run.exitCode, 143)
      assert.equal(run.wasKilled, false)
    },
  )

  // An exit inside the EXIT trap ends it at once: the scratch folder stayed.
  test(
    `${bash.label}: Stop at a pause in the function an EXIT trap calls lets that function finish`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await stopAt(
        context,
        bash.path,
        [
          '#!/bin/bash',
          'mkdir scratch',
          'remove() {',
          '  echo "removing $1"',
          '  "rm" -r "$1"',
          '}',
          'clean() {',
          '  remove scratch',
          '  echo cleaned',
          '}',
          'trap clean EXIT',
          'echo work',
          'exit 4',
        ],
        4,
      )

      // Assert
      assert.deepEqual(run.stacks[0]?.slice(0, 2), [
        'remove run.sh:4',
        'clean run.sh:8',
      ])
      assert.equal(run.left('scratch'), false)
      assert.equal(run.stdout, 'work\nremoving scratch\ncleaned\n')
      assert.equal(run.end?.wasAskedToEnd, true)
      assert.equal(run.wasKilled, false)
    },
  )

  // Such a function can take long, or try the failed work again; the EXIT trap cleans up behind it.
  test(
    `${bash.label}: Stop at a pause in the function another handler calls ends the script there, and its EXIT trap runs`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await stopAt(
        context,
        bash.path,
        [
          '#!/bin/bash',
          'again() {',
          '  echo "again"',
          '  touch after-the-stop',
          '}',
          'trap again ERR',
          "trap 'echo cleaned' EXIT",
          'false',
          'touch after-the-stop',
        ],
        3,
      )

      // Assert
      assert.equal(run.left('after-the-stop'), false)
      assert.equal(run.stdout, 'cleaned\n')
      assert.equal(run.exitCode, 143)
    },
  )
}
