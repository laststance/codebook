import {
  DEV_SERVER_STARTABLE_WITH,
  DEV_SERVER_ENV_LIMIT,
  DEV_SERVER_ENV_VALUE_LIMIT_CHARS,
  DEV_SERVER_STUDY_VERSION,
  START_OPTIONS_API,
} from './constants'
import { packageRootAnchor } from './nextHelp'

/**
 * The declarations the `devServer` help shows, one per case; each is the value of `configuration.devServer` beside the other fields of a version 3 configuration.
 * Served as `devServer.examples` and parsed by a test with {@link devServerDeclarationSchema}, so they cannot drift from the schema.
 */
export const DEV_SERVER_EXAMPLES = {
  variable: { env: { APP_MODE: 'local' } },
  wrappedVite: { command: 'vite', env: { APP_MODE: 'local' } },
  wrappedReactScripts: { command: 'react-scripts start' },
} as const

/**
 * Builds the `devServer` section of `codebook://help/repository-browser`: which start scripts run as they are, when to declare `devServer`, what it may hold and what the run says about it.
 * Why it exists: a chat that meets a refused start script or a config switched by a variable must find the declaration that lifts it, and what it owes the learner for the part that does not run. Called by the resource reader for the repository-browser help, after the adapters' own sections.
 * @returns The key `devServer` to spread into the help object.
 * @example devServerHelp().devServer.examples.variable // => { env: { APP_MODE: 'local' } }
 */
export function devServerHelp() {
  return {
    devServer: {
      anchor: packageRootAnchor('dev-server'),
      minimumApi: START_OPTIONS_API,
      summary: `configuration.devServer (API ${START_OPTIONS_API}, vite-dev and react-scripts-dev, configuration version 3) says what the app's own start script cannot say to Codebook. Leave it out when codebook_status reports the app ready and its config needs no variable.`,
      skippedStatements: `A dev or start script that joins statements with && starts from its last one, without any declaration (API ${START_OPTIONS_API}): node scripts/prepare.mjs && vp dev runs as vp dev. Codebook runs none of the statements before it. The readiness counts them (devScript.skippedStatements or startScript.skippedStatements, with a sentence in notes) and the run resource repeats the sentence in startNotes. Tell the learner, and ask them to run that preparation first when the app needs it. Codebook reads the script as sh does, quotes and comments included. Only a program (node, pnpm, a path, a name with a hyphen) or echo, true and test can be skipped. Any other command (cd, export, read, a program Codebook does not know by name), a NAME=value alone, a group, a command substitution, an expansion that sets a variable, and the operators ;, |, || and & stay refused, with or without blanks around them; when the skipped part is harmless all the same, declare the last command as devServer.command.`,
      env: `env sets 1 to ${DEV_SERVER_ENV_LIMIT} variables for the server, as NAME=value before the project's own command would: names of letters, digits and _, text values of at most ${DEV_SERVER_ENV_VALUE_LIMIT_CHARS} characters. They win over the script's own assignments and over .env files. Use it when the app's config reads a variable (process.env.NAME) that decides a setting Codebook refuses, or a port or address the page needs. PORT of a react-scripts app is a whole number from 1 to 65535. Refused: a secret by name or by shape (the configuration is saved; the learner puts it into the app's own .env file), the variables Codebook sets (HOST, BROWSER, CI and the like) and those that load code (NODE_OPTIONS and every other NODE_ name but NODE_ENV, LD_, DYLD_, npm_).`,
      command: `command names the one command that starts the server, for a script that only wraps it: concurrently … (react-scripts start stands in another script of package.json) or a file of the project that spawns the server (read it to see which command). Codebook reads neither wrapper. The command takes the forms the script itself may have (vite [dev|serve] or vp dev with --port, --mode and --config; exactly react-scripts start), no NAME=value before it and no shell syntax. It is refused while the app's own script is one Codebook starts by itself. codebook_status knows no declaration, so it lists such an app as not ready; when its script is its only gap, it reads startableWith ${DEV_SERVER_STARTABLE_WITH} (an app below the root in its packages entry; moreStartableWithDevServer counts those among morePackages, which stand at the status's details): start it with the declaration. Whatever else the wrapper starts does not run: tell the learner, and declare a Node API it starts as apiServer (vite-dev).`,
      examples: DEV_SERVER_EXAMPLES,
      runResource: `startNotes lists, in sentences for the learner, how the start differs from the project's own script: skipped statements, a declared command, declared variables by name. It stays on a run that failed to start.`,
      studies: `A run that declares devServer is saved as study format ${DEV_SERVER_STUDY_VERSION} (.study.v${DEV_SERVER_STUDY_VERSION}.json) with every field and rule of the format it would otherwise take. A Codebook older than API ${START_OPTIONS_API} lists it as saved by a newer Codebook and does not open it.`,
    },
  }
}
