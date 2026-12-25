import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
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

  for (const { what, lines, line, stdout } of [
    {
      what: 'in the function an EXIT trap calls',
      lines: ['trap clean EXIT', 'exit 4'],
      line: 5,
      stdout: 'row\ncleaned\n',
    },
    {
      // The words behind that function were taken for commands of the script.
      what: 'in a function an EXIT trap calls before other commands',
      lines: ["trap 'clean; echo finished' EXIT", 'exit 4'],
      line: 5,
      stdout: 'row\ncleaned\nfinished\n',
    },
    {
      // SIGTERM reached the script in the middle of its cleanup.
      what: 'in a $( … ) of the function an EXIT trap calls',
      lines: ['trap clean EXIT', 'exit 4'],
      line: 3,
      stdout: 'row\ncleaned\n',
    },
    {
      // The comment was taken for the call of the function.
      what: 'in the function an EXIT trap calls behind a comment with its name',
      lines: ['trap clean EXIT', 'exit 4 # clean'],
      line: 5,
      stdout: 'row\ncleaned\n',
    },
    {
      what: 'in the function an EXIT trap calls by a variable, set in a function',
      lines: ['task=clean', `arm() { trap '"$task"' EXIT; }`, 'arm'],
      line: 5,
      stdout: 'row\ncleaned\n',
    },
    {
      what: 'in an EXIT trap that has replaced itself and calls exit',
      lines: [
        `trap 'trap "echo never" EXIT; clean; echo finished; exit 9; echo never' EXIT`,
      ],
      line: 5,
      stdout: 'row\ncleaned\nfinished\n',
    },
  ])
    // An exit inside the EXIT trap ends it at once: the scratch folder stayed.
    test(
      `${bash.label}: Stop at a pause ${what} lets the whole trap finish`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await stopAt(
          context,
          bash.path,
          [
            '#!/bin/bash',
            'part() {',
            '  echo row; }',
            'clean() {',
            '  local text; text=$(part)',
            '  echo "$text"',
            '  "rm" -r scratch',
            '  echo cleaned; }',
            'mkdir scratch',
            ...lines,
          ],
          line,
        )

        // Assert
        assert.equal(run.left('scratch'), false)
        assert.equal(run.stdout, stdout)
        assert.equal(run.end?.wasAskedToEnd, true)
        assert.equal(run.wasKilled, false)
        assert.equal(run.console, '')
      },
    )

  // A `( … )` forgets in Bash 4 and later that the trap runs, so the script is ended there. The learner has to hear what may be left undone.
  test(
    `${bash.label}: Stop at a pause in a ( … ) of the EXIT trap finishes the trap, or says that it could not see it`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await stopAt(
        context,
        bash.path,
        [
          '#!/bin/bash',
          'part() {',
          '  echo row',
          '}',
          "trap '( part ); echo cleaned' EXIT",
          'echo work',
        ],
        3,
      )

      // Assert
      if (bash.path === '/bin/bash')
        assert.equal(run.stdout, 'work\nrow\ncleaned\n')
      else
        assert.match(
          run.console,
          /^Codebook could not see whether the EXIT trap of the script was already running/,
        )
      assert.equal(run.wasKilled, false)
    },
  )

  // The name of a function in the text of the trap was taken for proof that the trap runs, and an unknown name for any name.
  for (const { what, lines, stdout } of [
    {
      what: 'whose name stands in the EXIT trap',
      lines: ["trap 'echo work' EXIT", 'task=work', '"$task"'],
      stdout: 'work\n',
    },
    {
      what: 'that the EXIT trap calls too',
      lines: ["trap 'work' EXIT", 'task=work', '"$task"'],
      stdout: 'one\ntwo\n',
    },
    {
      what: 'after the script unset FUNCNAME',
      lines: ['unset FUNCNAME', 'work'],
      stdout: '',
    },
  ])
    test(
      `${bash.label}: Stop at a pause in a function ${what} runs nothing more of the script but the trap`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await stopAt(
          context,
          bash.path,
          [
            '#!/bin/bash',
            'work() {',
            '  echo one',
            '  echo two',
            '}',
            ...lines,
            'echo after',
          ],
          3,
        )

        // Assert
        assert.equal(run.stdout, stdout)
        assert.equal(run.exitCode, 143)
        assert.equal(run.wasKilled, false)
      },
    )

  // Bash runs a handler only behind the command it is in, whose text the Stop had cut, and a signal that is ignored ends nothing.
  for (const { what, traps, stdout, exitCode } of [
    {
      what: 'ignores SIGTERM',
      traps: ["trap '' TERM"],
      stdout: '',
      exitCode: 143,
    },
    {
      what: 'ignores SIGTERM and has an EXIT trap',
      traps: ["trap '' TERM", "trap 'echo cleaned' EXIT"],
      stdout: 'cleaned\n',
      exitCode: 143,
    },
    {
      what: 'handles SIGTERM and has an EXIT trap',
      traps: ["trap 'echo handled; exit 1' TERM", "trap 'echo cleaned' EXIT"],
      stdout: 'cleaned\n',
      exitCode: 143,
    },
  ])
    test(
      `${bash.label}: Stop at a pause in a subshell of a script that ${what} runs no other command of it`,
      { skip: bash.skip },
      async (context) => {
        for (const command of [
          'text=$(part)',
          'echo "the cut text: $(part)"',
          'sleep 1 | part',
          'part & wait',
          'read -r row < <(part)',
        ]) {
          // Act
          const run = await stopAt(
            context,
            bash.path,
            [
              '#!/bin/bash',
              'part() {',
              '  echo row',
              '}',
              ...traps,
              command,
              'echo after',
            ],
            3,
          )

          // Assert
          assert.equal(run.stdout, stdout, command)
          assert.equal(run.exitCode, exitCode, command)
          assert.equal(run.wasKilled, false, command)
        }
      },
    )

  // The subshell pauses before the script's own shell has told of its trap, so the first signal does nothing; its next command hears of the end.
  test(
    `${bash.label}: Stop at a pause in a ( … ) right behind the command that ignores SIGTERM runs no other command of the script`,
    { skip: bash.skip },
    async (context) => {
      // Act
      const run = await stopAt(
        context,
        bash.path,
        [
          '#!/bin/bash',
          'part() {',
          '  echo row',
          '}',
          "trap '' TERM",
          '( part )',
          'echo after',
        ],
        3,
      )

      // Assert
      assert.equal(run.stdout, '')
      assert.equal(run.exitCode, 143)
      assert.equal(run.wasKilled, false)
    },
  )

  // Its handler is all the cleanup such a script has.
  for (const { where, line } of [
    { where: 'in its own shell', line: 8 },
    { where: 'in a subshell', line: 3 },
  ])
    test(
      `${bash.label}: Stop ${where} runs the SIGTERM handler of a script without an EXIT trap, and nothing behind it`,
      { skip: bash.skip },
      async (context) => {
        // Act
        const run = await stopAt(
          context,
          bash.path,
          [
            '#!/bin/bash',
            'part() {',
            '  echo row',
            '}',
            'name=scratch; mkdir "$name"',
            'trap \'folder=$(printf %s "$name"); "rm" -r "$folder"; echo "cleaned for $1"\' TERM',
            'set -- ada',
            'text=$(part)',
            'echo after',
          ],
          line,
        )

        // Assert
        assert.equal(run.left('scratch'), false)
        assert.equal(run.stdout, 'cleaned for ada\n')
        assert.equal(run.exitCode, 143)
        assert.equal(run.wasKilled, false)
      },
    )

  // Nobody can see it from outside, and to let the trap go on would let any command go on.
  test(
    `${bash.label}: Stop while a script with an EXIT trap runs says that nobody saw whether the trap was running`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          "trap 'echo cleaned' EXIT",
          'echo ready',
          'sleep 30',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause, _count, server) {
          await pause.request('continue', { threadId: 1 })
          await waitUntil(
            () => server.paused === undefined,
            'the script to run',
          )
          await delay(200)
          return 'terminate'
        },
      })

      // Assert
      assert.equal(run.stdout, 'ready\ncleaned\n')
      assert.equal(
        run.console,
        'Codebook could not see whether the EXIT trap of the script was already running when it was stopped. If it was, the rest of that trap did not run.\n',
      )
    },
  )

  // The word exit, or the first line in newer versions, tells that the trap has begun; SIGTERM ended the script in the middle of it.
  test(
    `${bash.label}: Stop while the EXIT trap runs lets it finish`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          "trap 'echo begun; sleep 1; echo cleaned' EXIT",
          'echo ready',
          'exit 4',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause) {
          await pause.request('continue', { threadId: 1 })
          await delay(400)
          return 'terminate'
        },
      })

      // Assert
      assert.equal(run.stdout, 'ready\nbegun\ncleaned\n')
      assert.equal(run.console, '')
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
