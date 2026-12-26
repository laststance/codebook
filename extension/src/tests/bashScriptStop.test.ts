import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'

import {
  BASHES,
  type BashResult,
  folderWith,
  runUnderDebugger,
  SCRIPT_ENVIRONMENT,
} from './utils/bashUnderDebugger'

/** Where a script stands when it is stopped: it goes on once the file `go` is there. */
const HOLD = 'while [[ ! -e go ]]; do :; done'
/** How long after the stop that file comes. */
const HOLD_MS = 120

/** What a script did until its end. */
type ScriptEnd = BashResult & { files: Record<string, string> }

/** The files of a folder with what they hold, without those that hold the script and its place. */
function filesIn(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder)
      .filter((name) => !['run.sh', 'here', 'go'].includes(name))
      .map((name) => [name, readFileSync(`${folder}/${name}`, 'utf8')]),
  )
}

/** Runs a script without a debugger and ends it at its place as `kill -TERM -<group>` does; what is left after five seconds is killed. */
async function endedByKill(
  context: TestContext,
  bash: string,
  script: string,
): Promise<ScriptEnd> {
  const repository = await folderWith({ 'run.sh': script })
  context.after(() => repository.dispose())
  const child = spawn(bash, ['run.sh', 'ada', 'bob'], {
    cwd: repository.folder,
    detached: true,
    env: SCRIPT_ENVIRONMENT,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const output = { stdout: '', stderr: '' }
  child.stdout.on('data', (chunk) => (output.stdout += String(chunk)))
  child.stderr.on('data', (chunk) => (output.stderr += String(chunk)))
  const ended = new Promise<number>((resolve) => {
    child.on('close', (code, signal) =>
      resolve(code ?? (signal === 'SIGTERM' ? 143 : 137)),
    )
  })
  const group = -(child.pid ?? Number.NaN)
  await waitUntil(() => existsSync(repository.at('here')), 'the place')
  process.kill(group, 'SIGTERM')
  const last = setTimeout(() => process.kill(group, 'SIGKILL'), 5_000)
  await delay(HOLD_MS)
  writeFileSync(repository.at('go'), '')
  const exitCode = await ended
  clearTimeout(last)
  return { ...output, exitCode, files: filesIn(repository.folder) }
}

/** Runs the same script with a breakpoint at its place and presses Stop there. */
async function endedByStop(
  context: TestContext,
  bash: string,
  script: string,
): Promise<ScriptEnd & { console: string }> {
  const repository = await folderWith({ 'run.sh': script })
  context.after(() => repository.dispose())
  const line = script.split('\n').findIndex((row) => row.includes(HOLD)) + 1
  let going: Promise<void> | undefined
  const run = await runUnderDebugger({
    bash,
    folder: repository.folder,
    script: 'run.sh',
    args: ['ada', 'bob'],
    breakpoints: { 'run.sh': [line] },
    async onPause(pause) {
      // The editor reads them at every pause.
      await pause.scope('Locals')
      going = delay(HOLD_MS).then(() => writeFileSync(repository.at('go'), ''))
      return 'terminate'
    },
  })
  await going
  assert.equal(run.stops.length, 1)
  assert.equal(run.end?.wasAskedToEnd, true)
  assert.equal(isProcessGroupGone(run.server.pid ?? 0), true)
  const { stdout, stderr, exitCode, console } = run
  return {
    stdout,
    stderr,
    exitCode,
    console,
    files: filesIn(repository.folder),
  }
}

/** Each run has a folder of its own, which `env` prints. */
const withoutFolder = (text: string): string =>
  text.replaceAll(/codebook-bash-\w+/g, 'folder')

/** What Bash prints of a program that a signal ended names a process and pads the text by it. */
const withoutNumbers = (text: string): string =>
  text.replaceAll(/\d+/g, 'N').replaceAll(/ +/g, ' ')

/** Bash's report of a program that `SIGTERM` ended: with its number on a Mac, the word alone on Linux. */
const REPORT_OF_KILLED = /^.*Terminated(?:: \d+)?.*\n(?: *\d+ .*\| .*\n)?/gm

/**
 * Takes out that report, which any Bash leaves to chance where a shell waits for another one.
 * Bash 5.2 on Ubuntu 24.04 printed it for 36 of 60 plain `kill`s of one script.
 */
const withoutReport = (text: string): string =>
  text.replaceAll(REPORT_OF_KILLED, '')

/**
 * Takes out what Bash 3.2 leaves to chance where a shell waits for another one: it sees its own signal and the end of that shell in either order.
 * After a plain `kill`, without a debugger, one and the same script therefore ends with or without a report of the killed shell, with 0 or 143 in its trap's `$?`, and with a cleanup that one or two shells ran.
 */
const withoutChance = (text: string): string =>
  [
    ...new Set(
      withoutReport(text)
        .replaceAll(/^rm: scratch: .*\n/gm, '')
        .replaceAll(/\b(?:0|143)\b/g, 'status')
        .split('\n'),
    ),
  ].join('\n')
/**
 * The places where the script's own shell waits for the one that is stopped.
 * A background job is one of them: on a busy Mac, Bash 3.2 left the report out after 27 of 1,600 plain `kill`s of one script.
 */
const LEFT_TO_CHANCE = ['a pipeline', 'a $( … )', 'a background job']

/**
 * Takes out what is left to chance where the script reads from the shell that is stopped: that read ends before the script's own signal is handled, or behind it.
 * Bash 5.2 on Ubuntu 24.04 gave a trap the read's exit code (1) in 9 of 100 plain `kill`s, and its empty variable in 12 of 100.
 */
const withoutReadEnd = (text: string): string =>
  text
    .replaceAll(/^(handled|cleaned) [01] /gm, '$1 status ')
    .replaceAll(/^text=\n/gm, '')

const TRAPS: ReadonlyArray<{
  what: string
  lines: string[]
  /** The places to compare, where the paused shell itself runs the trap; every one without them. */
  places?: string[]
}> = [
  { what: 'sets no trap', lines: [] },
  {
    what: 'has an EXIT trap',
    lines: [`trap 'echo "cleaned $? $1 $#"; echo late >&2; rm scratch' EXIT`],
  },
  {
    what: 'has a TERM trap',
    lines: [`trap 'echo "handled $? $1 $#"; echo late >&2; rm scratch' TERM`],
  },
  {
    what: 'has a TERM trap that calls exit',
    lines: [`trap 'text=$(echo handled); echo "$text"; exit 7' TERM`],
  },
  {
    what: 'has a TERM trap that reads a line of its input',
    lines: [
      `trap 'if read -r line; then echo "read $line"; else echo "nothing to read"; fi' TERM`,
    ],
    places: ['a function', 'the function its EXIT trap calls'],
  },
  {
    what: 'has a TERM and an EXIT trap',
    lines: [`trap 'echo handled' TERM`, `trap 'echo cleaned; rm scratch' EXIT`],
  },
  { what: 'ignores SIGTERM', lines: [`trap '' TERM`] },
  {
    what: 'sets set -e with pipefail and an EXIT trap',
    lines: ['set -eo pipefail', `trap 'echo "cleaned"; rm scratch' EXIT`],
  },
  {
    what: 'has closed its error output and writes to descriptors 211 and 212 in its trap',
    lines: [
      'exec 211>&1 212>&1 2>&-',
      `trap 'if : >&2; then echo open; else echo closed; fi; echo one >&211; echo two >&212' EXIT`,
    ],
    // Elsewhere Bash gives the closed number 2 to the pipe of its `$( … )` or pipeline: after a plain `kill`, the trap found it open in 224 of 400 runs of Bash 3.2.
    places: ['a function'],
  },
  {
    what: 'exports everything and lists its environment in its trap',
    lines: ['set -a', `trap 'env; exit 3' TERM`],
  },
]

const PLACES: ReadonlyArray<{ where: string; lines: string[] }> = [
  {
    where: 'the function its EXIT trap calls',
    lines: ["trap 'part; echo finished; rm scratch' EXIT", 'exit 4'],
  },
  { where: 'a function', lines: ['part x y z'] },
  {
    where: 'the function its TERM trap calls',
    lines: ["trap 'part; echo finished' TERM", 'kill -TERM $$'],
  },
  { where: 'a $( … )', lines: ['text=$(part)', 'echo "text: $text"'] },
  {
    where: 'a <( … )',
    lines: ['read -r text < <(part)', 'echo "text: $text"'],
  },
  { where: 'a pipeline', lines: ['part | cat'] },
  { where: 'a background job', lines: ['part & wait'] },
]

for (const bash of BASHES) {
  for (const { what, lines: traps, places } of TRAPS)
    for (const { where, lines } of PLACES.filter(
      (place) => places?.includes(place.where) ?? true,
    ))
      // Codebook ended a script by ways of its own, and each of them met a script that it ran on in, or whose cleanup it cut.
      test(
        `${bash.label}: Stop at a pause in ${where} of a script that ${what} does what kill does to it without a debugger`,
        { skip: bash.skip },
        async (context) => {
          // Arrange
          const script = [
            '#!/bin/bash',
            'part() {',
            '  : >here',
            `  ${HOLD}`,
            '  echo "part goes on"',
            '}',
            'touch scratch',
            ...traps,
            ...lines,
            'echo "after"',
            'touch after',
            '',
          ].join('\n')

          // Act
          const killed = await endedByKill(context, bash.path, script)
          const stopped = await endedByStop(context, bash.path, script)

          // Assert
          const comparable = (text: string): string => {
            if (where === 'a <( … )') return withoutReadEnd(text)
            if (!LEFT_TO_CHANCE.includes(where)) return text
            return bash.path === '/bin/bash'
              ? withoutChance(text)
              : withoutReport(text)
          }
          assert.equal(
            withoutFolder(comparable(stopped.stdout)),
            withoutFolder(comparable(killed.stdout)),
          )
          assert.deepEqual(stopped.files, killed.files)
          assert.equal(stopped.exitCode, killed.exitCode)
          assert.equal(
            withoutNumbers(comparable(stopped.stderr)),
            withoutNumbers(comparable(killed.stderr)),
          )
        },
      )
}
