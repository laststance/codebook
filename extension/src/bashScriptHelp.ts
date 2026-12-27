import { z } from 'zod'

import { bashScriptConfigSchema } from './bashScriptConfigSchemas'
import {
  API_VERSION,
  BASH_LISTED_VARIABLES_LIMIT,
  STOP_REPLAY_MAX_ELEMENTS,
  BASH_SCRIPT_API,
  BASH_SCRIPT_PROFILE,
  BASH_SCRIPT_RUN_TIMEOUT_MS,
  BASH_SCRIPT_SOURCE_LIMIT_BYTES,
  BASH_VALUE_MAX_CHARS,
  CONFIGURED_OBSERVATION_LIMIT,
  OPEN_SAVED_REPLAY_HELP,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  SOURCE_RANGE_MAX_LINES,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { citableEventsHelp } from './utils/citableEventsHelp'
import { BASH_STOP_NOT_REACHED_NOTE } from './utils/describeBashScriptEnd'

/** Builds the `save` section: what is recorded, when a replay is complete, and how the chat saves its explanation. */
function bashScriptSaveHelp() {
  return {
    summary:
      'A confirmed bash-script run is saved as a Bash script replay: recording starts after the learner confirmed, the history seals when the script ends, fails or is stopped, the chat saves its explanation through codebook_explain_node_history, and the learner keeps it with Save learning replay. Opening the replay runs nothing.',
    requires: `codebook_status reports API ${BASH_SCRIPT_API} or later.`,
    recorded: [
      "The script, its folder, how many arguments it got, the expected exit code, the script's first line and the version of Bash.",
      'Its output on both channels, with secrets masked and private folders hidden.',
      `At each declared stop: the executed source, up to 16 stack frames, and what the editor shows open at the pause: the paused function's locals, or outside a function the script's own variables, the arguments, $?, PIPESTATUS and PWD. Whatever else the stop asks for stands under Declared values. An array keeps its first ${STOP_REPLAY_MAX_ELEMENTS} elements. A caller keeps its name and line, no values. An argument is recorded where the script holds it ($1), unless it says that it is a secret: by the name of its flag or variable (--token abc, --password=abc, --otp 123456, PGPASSWORD=abc), also inside an argument that holds a whole command (run -- --token abc), or by its shape (a known key form, a long random run of letters and digits).`,
      'The end: the exit code beside the expected one; or that the run failed, or that the learner or Codebook stopped it; and each stop that could not be shown for certain, with the reason.',
    ],
    complete:
      'A replay is complete when every declared stop was reached with its source and values, the script ended by itself, and bashScript.captureMissing is empty. An exit code other than the expected one is an observed result.',
    route: [
      'Explain each stop in the chat while the run is paused there.',
      'Once the run reads ended, stopped or failed, read bashScript.history: unavailable or failed saves nothing.',
      citableEventsHelp('bashScript.historyUri', 'every stop and the end'),
      'Call codebook_explain_node_history with expectedRevision 0 (or the current revision), citing every explained stop (with its sourceHash), the end, and any output you rely on (with its channel).',
      "Say that the replay is saved only when bashScript.learningCoverage is complete and bashScript.captureMissing is empty; else name each missing part. Never mark the learner's understanding.",
      `Tell the learner that Save learning replay in the status bar keeps the replay. ${OPEN_SAVED_REPLAY_HELP}`,
    ],
  }
}

/**
 * Builds the `codebook://help/bash-script` resource.
 * Called by `readResource`.
 * @returns The help as data.
 * @example bashScriptHelp().profile // => 'bash-script'
 */
export function bashScriptHelp() {
  return {
    apiVersion: API_VERSION,
    sinceApi: BASH_SCRIPT_API,
    profile: BASH_SCRIPT_PROFILE,
    adapter: 'bash',
    configurationSchema: z.toJSONSchema(bashScriptConfigSchema, {
      io: 'input',
    }),
    summary:
      "Runs one Bash script of the repository once, with its arguments, in a folder of the repository, and with the Bash its first line names. After the learner confirms, Codebook's own `codebook-bash` debugger pauses it at the declared lines, in the script and in the files it sources, also inside `$( … )`, pipelines, subshells, background jobs and coprocesses. Its output, its exit code and `$?` stay as they are without the debugger. Codebook writes nothing into the repository; the script does whatever it does.",
    prerequisites: [
      'macOS or Linux, with the Bash the script names: 3.2 (the /bin/bash of macOS) or later. No debugger extension and no installation is needed. macOS is verified; Linux is not yet. Windows is not supported in this version.',
      'A trusted workspace.',
    ],
    sources: [
      `A Bash file can be cited by the extension .sh or .bash, or without an extension by its first line: "#!/bin/bash", "#!/usr/bin/env bash", or "# shellcheck shell=bash" in a file others source. It may have up to ${BASH_SCRIPT_SOURCE_LIMIT_BYTES} bytes.`,
      `codebook_source answers a file of more than ${REPOSITORY_SOURCE_LIMIT_BYTES} bytes only in ranges: find the function with your own search, then pass startLine and endLine (at most ${SOURCE_RANGE_MAX_LINES} lines). hash and lineCount are the whole file's, so cite with them.`,
      'The script itself need not be cited: to explain a function of a file, run any script of the repository that sources that file, or a copy of its beginning, and stop in the cited file.',
    ],
    refusedScripts: [
      'Refused: sh, zsh and other shells, and `--posix`, `-p`, `-x`, `-v`, `-n` or `-k` in the first line.',
      'Refused: a script, or a cited file, that sets a DEBUG, RETURN or CHLD trap, turns on set -x, set -v, set -T, set -k, extdebug or POSIX mode, turns off builtins (enable -n), limits the open files to fewer than 213 (ulimit -n), names a function builtin, or reads $-. The debugger is a DEBUG trap that functions inherit, so such a script would behave otherwise under it. The refusal names the line. A text that only mentions such a command (`echo "use set -x"`) is refused too, and the refusal shows the text.',
      'A script that reads the keyboard finds an empty standard input: explain it from its source, or run a path of it that asks nothing.',
    ],
    confirmation: [
      'Before the script starts, the learner is asked in an editor dialog that names the script, its folder and its arguments. The run reads `confirming`; tell the learner to answer there. The chat cannot answer it, and another start is refused with `BUSY` meanwhile.',
      'A script can change files, databases or remote services, and Codebook does not judge that: read it first, choose arguments that only read when you can, and tell the learner what this run changes.',
      'A declined or unanswered dialog fails the run with `BASH_SCRIPT_NOT_CONFIRMED`; nothing was run or recorded.',
    ],
    stops: [
      'Put a stop on the line where a command begins. An empty line, a comment, a lone fi, done or bracket, the line that only names a function, a case pattern, a later line of a long command and the text of a here-document hold no stop: the refusal names the line to use.',
      'Lines inside a `$( … )` or `<( … )` that spans several lines hold no stop, because Bash numbers them wrongly. Stop where it begins, or in a function it calls.',
      'Each stop pauses once, the first time its line is reached. The stops pause in the order the script runs: read `bashScript.pause.stopIndex`.',
      BASH_STOP_NOT_REACHED_NOTE,
      'Once the script has set a trap handler for a signal or an error (`trap … INT`, `trap … ERR`), it is not paused in a file it sources by a relative name (`. ./lib.sh`), because the handler may have read another file under that name. Stop in the script itself, or explain that file from source.',
      "A line is shown only when it is certain that the command is that line's and that the file holds the text Bash read. `bashScript.stopsDeclined` names each stop that may have been reached without that certainty, with the reason in `note`: the file changed before or after Bash read it, the script read two files or two versions of one under the same name, that name can mean several files, no file is proven to be the one that was read, or the code of an eval or of a trap handler may have run under the line's number. Whether its line ran is not known: do not say that it did. Tell the learner the note, and explain that stop from source, as not observed.",
    ],
    values: [
      "Locals of the paused function, `$1` to `$#`, `$?`, `PIPESTATUS` and `PWD` belong to that function. Bash does not keep a calling function's locals apart: the editor lists them under Globals and Callers, and lower frames show their line only.",
      "`$0`, `BASH_SOURCE`, `FUNCNAME`, `BASH_LINENO` and `LINENO` read as the script itself reads them at the stop's line, index 0 being the paused frame and each name in the form Bash has it (`bin/tool`, `./lib.sh`). `$0` is what one types to start the script: `./check.sh` when it lies in the folder of the run. Inspect `$0` and `BASH_SOURCE[0]` when the question is how a script finds its own place.",
      `Outside a function the editor opens Script variables: the first ${BASH_LISTED_VARIABLES_LIMIT} by name, and it says how many more there are. Ask for one of those by its name.`,
      `Inspect a name (\`files\`), an element (\`files[0]\`, \`count[apples]\`), or \`$1\`, \`$#\`, \`$?\`. A name that is not set reads as unavailable. When a value is there but Codebook cannot read it, \`unavailableReason\` says why: it works out no index such as \`files[i + 1]\` or \`files[-1]\`, and follows no name reference (\`local -n item=files\`), which shows as \`refers to files\`: ask for the name it refers to. A value of more than ${BASH_VALUE_MAX_CHARS} characters shows its length only.`,
      'A variable whose name can hold a secret (`API_TOKEN`, `password`) reads as [masked]; Codebook never asks the shell for its value. So does a credential that its shape gives away, whatever the variable is called: a cookie, a `Basic` value, the `code` in a URL, a password inside the JSON of an answer. Do not repeat such a text in the chat.',
      "In a function that a trap handler calls, newer versions of Bash name the interrupted command as BASH_COMMAND. In Bash 3.2 a local that was declared without a value reads as an empty text; Bash 5 reads it as not set. Reading a script's variables changes none of them. A script that prints all its variables, functions or traps also prints the debugger's, whose names begin with __codebook_.",
      "Step Over, Step Into, Step Out and Continue are the learner's, at any pause: the run then reads `learner-paused` where a step ended, with nothing captured there, and a step that reaches a declared stop reads `paused` at that stop. Pause and the Debug Console answer with a sentence and change nothing: declare a stop, or ask the learner to set a breakpoint, on the line you want to see. A breakpoint added while the script runs counts from its next pause on.",
    ],
    walkthrough: [
      "1. Read the script and the functions the question is about, and publish an article that cites every stop's lines.",
      '2. Call `codebook_start` with `profile: "bash-script"` and a configuration like the example. Tell the learner first what the script does with these arguments.',
      '3. Read the run resource with `waitSeconds: 45`: it answers as soon as the editor asks the learner, the script pauses, or the run ends. At `confirming` ask the learner to answer the dialog and read again the same way; do not end your turn there and do not wait with a sleep command.',
      '4. At each `paused` stop read `bashScript.pause` and explain it in the chat, then call `codebook_continue` with `bashScript.continueArguments` (`answer: "next"`).',
      '5. At `learner-paused` ask the learner to continue in the debugger, then read the run again.',
      '6. At `ended` read `bashScript.result` (`exitCode` beside `expectedExitCode`) and `bashScript.stopsNotReached`. Say so when a stop was not reached, with its note in `bashScript.stopsDeclined` or else `bashScript.stopsNotReachedNote`, and never explain its values.',
      '7. Save the explanation (section save), then call `codebook_stop`. The output stays in its terminal until the next run or a replay takes the column.',
    ],
    stopping:
      '`codebook_stop`, at a pause or while the script runs, ends it as `kill` from a terminal does: the script and everything it started get SIGTERM, and the debugger lets go. What is cleaned up, and whether the script goes on, is up to its own traps; what they print is recorded. What is left after 5 seconds is killed, and `bashScript.exitTrapNote` then says that nobody knows how far its EXIT trap came. When the learner presses Stop in the debugger, the run reads `stopped` with `stoppedBy: "learner"`: the script was interrupted, so its exit code is no result. If the editor goes away while the script is paused, the script gets SIGTERM too. Programs that the script leaves running in the background get SIGTERM, and SIGKILL 2 seconds later, before the run reads `ended`; when `bashScript.cleanupConfirmed` is false, `bashScript.cleanupUnconfirmable` names the process group that is still there: tell the learner to look for it and end it. Codebook does not see a program the script gave a process group of its own (`set -m`, `setsid`): the learner ends that one.',
    save: bashScriptSaveHelp(),
    configurationExample: {
      version: 1,
      adapter: 'bash',
      book: {
        bookId: '<bookId>',
        nodeId: '<nodeId>',
        revision: 1,
        anchorIndex: 0,
      },
      script: 'scripts/check',
      args: ['--only', 'links'],
      expectedExitCode: 0,
      source: {
        path: 'scripts/check',
        hash: '<64-hex-sha256>',
        line: 41,
        column: 3,
      },
      inspections: [
        { path: 'files', mode: 'value', required: true },
        { path: '$1', mode: 'value', required: false },
      ],
    },
    limits: {
      runningTimeoutMs: BASH_SCRIPT_RUN_TIMEOUT_MS,
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      stops: CONFIGURED_OBSERVATION_LIMIT,
    },
    anchors: {
      BASH_SCRIPT_SOURCE_REFUSED: ERROR_RECOVERY.BASH_SCRIPT_SOURCE_REFUSED,
      BASH_SCRIPT_NOT_CONFIRMED: ERROR_RECOVERY.BASH_SCRIPT_NOT_CONFIRMED,
      BASH_SCRIPT_FAILED: ERROR_RECOVERY.BASH_SCRIPT_FAILED,
    },
  }
}
