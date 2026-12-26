import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { planBashScriptExecution } from '../utils/planBashScriptExecution'

import {
  bashDeclaration,
  type DeclaredBashStop,
} from './utils/bashScriptRunHarness'
import { folderWith } from './utils/bashUnderDebugger'

/** Plans a run over the given files, on a machine whose `PATH` holds the system's programs. */
async function plan(
  context: TestContext,
  files: Record<string, string>,
  options: {
    script?: string
    stops?: DeclaredBashStop[]
    cwd?: string
    searchPath?: string
  } = {},
) {
  const repository = await folderWith(files)
  context.after(() => repository.dispose())
  const script = options.script ?? 'run'
  const { cwd } = options
  return planBashScriptExecution({
    workspace: repository.folder,
    configuration: bashDeclaration(
      repository.folder,
      script,
      options.stops ?? [{ path: script, line: 2, values: ['$?'] }],
      cwd === undefined ? {} : { cwd },
    ),
    environment: { PATH: options.searchPath ?? '/usr/bin:/bin' },
    hideRoots: (text) => text,
    signal: context.signal,
  }).catch((error: unknown) => {
    assert.ok(error instanceof StudyError)
    return `${error.code} ${String(error.details?.reason)}: ${error.message}`
  })
}

/** The one refusal most tests expect, by its reason and its sentence. */
const refused = (reason: string, sentence: string): string =>
  `BASH_SCRIPT_SOURCE_REFUSED ${reason}: ${sentence} Nothing was run.`

// `sh` ignores the file the debugger is loaded through, so the script would run to its end without a pause.
test('a script whose first line names no Bash is refused with the line', async (context) => {
  // Act
  const answers = await Promise.all(
    [
      '#!/bin/sh',
      '#!/usr/bin/env zsh',
      '# no first line',
      '#!/bin/bash -x',
      '#!/bin/bash -ek',
    ].map((firstLine) => plan(context, { run: `${firstLine}\necho hello\n` })),
  )

  // Assert
  assert.deepEqual(answers, [
    refused(
      'interpreter',
      '"run" starts with "#!/bin/sh", which names sh. Codebook pauses scripts of Bash 3.2 or later only, named by a path or by env.',
    ),
    refused(
      'interpreter',
      '"run" starts with "#!/usr/bin/env zsh", which names zsh. Codebook pauses scripts of Bash 3.2 or later only, named by a path or by env.',
    ),
    refused(
      'interpreter',
      '"run" has no first line that names Bash, such as "#!/bin/bash". Codebook runs a script with the Bash its first line names.',
    ),
    refused(
      'interpreter',
      '"run" starts with "#!/bin/bash -x". Codebook cannot pause a script that Bash runs with "-x".',
    ),
    refused(
      'interpreter',
      '"run" starts with "#!/bin/bash -ek". Codebook cannot pause a script that Bash runs with "-ek".',
    ),
  ])
})

// Another Bash than the one the script asks for could behave otherwise than the learner's own run.
test('a script runs with the Bash and the options its first line names', async (context) => {
  // Act
  const byPath = await plan(context, { run: '#!/bin/bash -eu\necho hello\n' })
  const byEnv = await plan(context, {
    run: '#!/usr/bin/env bash\necho hello\n',
  })
  const missing = await plan(
    context,
    { run: '#!/usr/bin/env bash\necho hello\n' },
    { searchPath: '/nowhere' },
  )

  // Assert
  assert.ok(typeof byPath !== 'string' && typeof byEnv !== 'string')
  assert.deepEqual([byPath.bash, byPath.bashOptions], ['/bin/bash', ['-eu']])
  assert.match(byEnv.bash, /^(?:\/usr)?\/bin\/bash$/)
  assert.equal(
    missing,
    refused(
      'interpreter',
      '"run" starts with "#!/usr/bin/env bash", but this machine has no bash to run it with.',
    ),
  )
})

// Measured: each of these gives another output under the debugger than alone.
test('a script or a cited file that the debugger would change is refused with the line that does it', async (context) => {
  // Arrange
  const lines = [
    "trap 'seen=1' DEBUG",
    'if true; then trap - RETURN; fi',
    'trap "echo $(date)" INT CHLD',
    'set -ex',
    'set -o xtrace',
    'case $- in *i*) ;; esac',
    'shopt -s extdebug',
  ]

  // Act
  const answers = await Promise.all(
    lines.map((line) =>
      plan(context, { run: `#!/bin/bash\necho a\n${line}\n` }),
    ),
  )
  const inCitedFile = await plan(
    context,
    { run: '#!/bin/bash\n. ./lib.sh\n', 'lib.sh': 'echo a\nset -x\n' },
    { stops: [{ path: 'lib.sh', line: 1, values: ['$?'] }] },
  )

  // Assert
  const closing =
    "Codebook's Bash debugger is itself a trap that functions inherit, so the script would not behave as it does alone. Explain a script or a file without it."
  assert.deepEqual(
    answers,
    [
      'sets or removes a trap on DEBUG',
      'sets or removes a trap on RETURN',
      'sets or removes a trap on CHLD',
      'turns on its own command trace (set -x)',
      'turns on its own command trace (set -x)',
      'reads its own option letters ($-), which the debugger adds a letter to',
      "turns on Bash's own debugger mode (extdebug)",
    ].map((what) =>
      refused('debugger-conflict', `"run" line 3 ${what}. ${closing}`),
    ),
  )
  assert.equal(
    inCitedFile,
    refused(
      'debugger-conflict',
      `"lib.sh" line 2 turns on its own command trace (set -x). ${closing}`,
    ),
  )
})

// A quoted signal replaced the debugger's trap, and the declared stop was never reached.
test('a trap or an option is found however the script writes it', async (context) => {
  // Arrange
  const lines = [
    "trap 'echo seen' 'DEBUG'",
    'trap "echo seen" sigdebug INT',
    `trap 'echo seen' ${osConstants.signals.SIGCHLD}`,
    'trap -- "echo \\"DEBUG\\"" "RETURN"',
    'x=$(trap -p DEBUG)',
    'cd / && { builtin trap - DEBUG; }',
    'set "-x"',
    "set -eo pipefail -o 'xtrace'",
    'set -v',
    'set +T',
    'shopt -so functrace',
    'echo "flags: $SHELLOPTS"',
    'echo "${-//e}"',
    'enable -n printf',
    'function builtin { :; }',
    "2>/dev/null trap ':' DEBUG",
    '<<<x >&2 set -x',
    'set -ek',
    'shopt -s -o keyword',
    'ulimit -n 128',
    '(ulimit -c 0 -Sn "212"; make)',
  ]
  const continued = '#!/bin/bash\necho a\ntrue && \\\n  set -x\n'

  // Act
  const answers = await Promise.all(
    [...lines.map((line) => `#!/bin/bash\necho a\n${line}\n`), continued].map(
      (run) => plan(context, { run }),
    ),
  )

  // Assert
  const found = answers.map(
    (answer) =>
      typeof answer === 'string' &&
      /"run" line (\d) (.*?)\. Codebook's Bash debugger/.exec(answer)?.slice(1),
  )
  assert.deepEqual(found, [
    ['3', 'sets or removes a trap on DEBUG'],
    ['3', 'sets or removes a trap on DEBUG'],
    ['3', 'sets or removes a trap on CHLD'],
    ['3', 'sets or removes a trap on RETURN'],
    ['3', 'prints a trap on DEBUG'],
    ['3', 'sets or removes a trap on DEBUG'],
    ['3', 'turns on its own command trace (set -x)'],
    ['3', 'turns on its own command trace (set -x)'],
    ['3', 'prints its own lines as it reads them (set -v)'],
    ['3', 'changes which traps functions inherit (set -T)'],
    ['3', 'changes which traps functions inherit (set -T)'],
    [
      '3',
      'reads its own option letters ($-), which the debugger adds a letter to',
    ],
    [
      '3',
      'reads its own option letters ($-), which the debugger adds a letter to',
    ],
    ['3', 'turns off commands of Bash itself (enable -n)'],
    [
      '3',
      'defines a function with the name builtin, which the debugger calls its own commands through',
    ],
    ['3', 'sets or removes a trap on DEBUG'],
    ['3', 'turns on its own command trace (set -x)'],
    [
      '3',
      "takes assignments behind a command as its environment (set -k), also in the debugger's own commands",
    ],
    [
      '3',
      "takes assignments behind a command as its environment (set -k), also in the debugger's own commands",
    ],
    [
      '3',
      'limits the open files to fewer than 213 (ulimit -n), too few for the debugger',
    ],
    [
      '3',
      'limits the open files to fewer than 213 (ulimit -n), too few for the debugger',
    ],
    ['4', 'turns on its own command trace (set -x)'],
  ])
})

// The debugger reads the two before every command, and each time it would run what stands in the brackets.
test('a script that makes a name reference of LINENO or BASH_COMMAND is refused with the text', async (context) => {
  // Act
  const answers = await Promise.all(
    ["declare -n LINENO='a[i++]'", 'local -rn BASH_COMMAND=other'].map((line) =>
      plan(context, { run: `#!/bin/bash\n${line}\n` }),
    ),
  )

  // Assert
  for (const answer of answers)
    assert.match(
      String(answer),
      /"run" line 2 holds the text .*, and Codebook cannot rule out that it makes a name reference of a variable the debugger reads before every command\./,
    )
})

// Refusing ordinary traps and options would keep most scripts out.
test('ordinary traps and options, and a comment about a trap, are no conflict', async (context) => {
  // Act
  const planned = await plan(context, {
    run: [
      '#!/bin/bash',
      'set -euo pipefail',
      'trap \'echo "$DEBUG ended"\' EXIT INT TERM',
      'trap - EXIT',
      'trap() { builtin trap "$@"; }',
      'set -- -x "$@"',
      '  # trap x DEBUG; set -x',
      'signals=$(builtin trap -p TERM INT)',
      '[ $# -gt 9 ] && { builtin trap; exit; }',
      'name="run-$$-$RANDOM"',
      'set +o posix',
      '{ set +x; } 2>/dev/null',
      'log DEBUG "starting"',
      'case $1 in -x) set -- -v ;; esac',
      "perl -e 'print $-[0]'",
      'builtin echo a',
      'ulimit -n 213; ulimit -Sn "$MAX_FILES"; ulimit -c 0',
      'set +k; grep keyword notes.txt',
      '',
    ].join('\n'),
  })

  // Assert
  assert.equal(typeof planned, 'object')
})

// Such a line only mentions the command, as far as Codebook can read it. A misread bracket once let `trap ':' DEBUG` through, so the text counts, and the refusal shows it.
test('a text that could be one of these commands is refused by its text, wherever it stands', async (context) => {
  // Arrange
  const lines = [
    'echo "use set -x to trace"',
    'cat <<< "$-"',
    'cat <<TEXT\nflags: ${SHELLOPTS}\nTEXT',
    'set -e # no set -v needed',
    'answer="$( ((1)); echo ok)"; trap \':\' DEBUG',
    "trap 'echo one\necho two' RETURN",
    'eval "trap - CHLD"',
  ]

  // Act
  const answers = await Promise.all(
    lines.map((line) => plan(context, { run: `#!/bin/bash\n${line}\n` })),
  )

  // Assert
  const found = answers.map(
    (answer) =>
      typeof answer === 'string' &&
      /"run" line (\d) (.*)\. Codebook's Bash debugger/.exec(answer)?.slice(1),
  )
  assert.deepEqual(found, [
    [
      '2',
      'holds the text "set -x", and Codebook cannot rule out that it turns on its own command trace (set -x)',
    ],
    [
      '2',
      'holds the text "$-", and Codebook cannot rule out that it reads its own option letters ($-), which the debugger adds a letter to',
    ],
    [
      '3',
      'holds the text "SHELLOPTS", and Codebook cannot rule out that it reads its own option letters ($-), which the debugger adds a letter to',
    ],
    [
      '2',
      'holds the text "set -v", and Codebook cannot rule out that it prints its own lines as it reads them (set -v)',
    ],
    ['2', 'sets or removes a trap on DEBUG'],
    ['2', 'sets or removes a trap on RETURN'],
    [
      '2',
      'holds the text "trap - CHLD", and Codebook cannot rule out that it sets or removes a trap on CHLD',
    ],
  ])
})

// A stop there would never be reached, and the learner would wait for a pause that cannot come.
test('a stop on a line Bash does not pause on is refused with the line to use', async (context) => {
  // Act
  const answer = await plan(
    context,
    { run: "#!/bin/bash\nawk '\n  { print }\n' file\n" },
    { stops: [{ path: 'run', line: 3, values: ['$?'] }] },
  )

  // Assert
  assert.equal(
    answer,
    refused(
      'stop-line',
      'Stop 0 cannot pause: "run" line 3 is part of the command that begins on line 2. Use line 2.',
    ),
  )
})

// The script must be the repository's own, and a stop in another language can never pause a shell.
test('a script outside the repository and a stop in a file that is no Bash are refused', async (context) => {
  // Arrange
  const outside = await folderWith({ evil: '#!/bin/bash\necho a\n' })
  context.after(() => outside.dispose())
  const repository = await folderWith({ 'notes.md': '# Notes\ntext\n' })
  context.after(() => repository.dispose())
  symlinkSync(outside.at('evil'), repository.at('run'))
  const planLinked = (script: string, path: string) =>
    planBashScriptExecution({
      workspace: repository.folder,
      configuration: bashDeclaration(repository.folder, script, [
        { path, line: 2, values: ['$?'] },
      ]),
      environment: { PATH: '/bin' },
      hideRoots: (text) => text,
      signal: context.signal,
    }).catch((error: Error) => error.message)

  // Act
  const linked = await planLinked('run', 'notes.md')
  const inNotes = await plan(
    context,
    { run: '#!/bin/bash\necho a\n', 'notes.md': '# Notes\ntext\n' },
    { stops: [{ path: 'notes.md', line: 2, values: ['$?'] }] },
  )

  // Assert
  assert.equal(
    linked,
    'Script "run" is no file inside the opened repository. Nothing was run.',
  )
  assert.equal(
    inNotes,
    refused('stop-file', 'Stop 0 lies in "notes.md", which is no Bash file.'),
  )
})

// `$0` is part of what many scripts print and find their files with.
test('the script is started by its path from the declared folder', async (context) => {
  // Act
  const planned = await plan(
    context,
    { 'tools/run': '#!/bin/bash\necho a\n', 'app/keep': '' },
    { script: 'tools/run', cwd: 'app' },
  )

  const inItsFolder = await plan(
    context,
    { 'tools/run': '#!/bin/bash\necho a\n' },
    { script: 'tools/run', cwd: 'tools' },
  )

  // Assert
  assert.ok(typeof planned !== 'string' && typeof inItsFolder !== 'string')
  assert.equal(planned.scriptName, join('..', 'tools', 'run'))
  assert.equal(planned.cwd.realPath, join(planned.workspace, 'app'))
  // As the system names it: `${0%/*}` is its folder then.
  assert.equal(inItsFolder.scriptName, './run')
})

// Every row that held a word like `set` had the whole list read again: 16 seconds for this one, in which the editor stood still.
test('a script with a list of 5,000 paths that hold the word set is checked at once', async (context) => {
  // Arrange
  const paths = Array.from(
    { length: 5000 },
    (_, index) => `  "folder/set/address-${index}"`,
  )
  const run = ['#!/bin/bash', 'paths=(', ...paths, ')', 'set -x', ''].join('\n')
  const startedAt = performance.now()

  // Act
  const answer = await plan(context, { run })

  // Assert
  assert.match(String(answer), /"run" line 5004 turns on its own command trace/)
  assert.ok(performance.now() - startedAt < 5000)
})
