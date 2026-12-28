// Preloaded with `--require` into Mocha's own launcher (`mocha/bin/mocha.js`) when a run asks which command it would start: the launcher reads the project's configuration, sorts Node's options from Mocha's, and starts Node with them. This file answers that command instead of starting it, so no test file loads.
import childProcess from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

import { MOCHA_COMMAND_ANSWER_VARIABLE } from './packageTestRunnerConstants'

/** Puts the answer in the place of the launcher's start; does nothing in a process Codebook did not start for it. Runs once, as Node loads this preload. @example answerStartedCommand() */
function answerStartedCommand(): void {
  const answerFile = process.env[MOCHA_COMMAND_ANSWER_VARIABLE]
  Reflect.deleteProperty(process.env, MOCHA_COMMAND_ANSWER_VARIABLE)
  if (!answerFile) return
  Reflect.set(
    childProcess,
    'spawn',
    (_program: string, commandArguments: readonly string[]): never => {
      writeFileSync(answerFile, JSON.stringify(commandArguments), {
        mode: 0o600,
      })
      process.exit(0)
    },
  )
  // Mocha 12 imports `spawn` by name.
  syncBuiltinESMExports()
}

answerStartedCommand()
