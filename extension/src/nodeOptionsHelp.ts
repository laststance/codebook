import {
  NODE_OPTION_FLAGS,
  NODE_OPTION_LIST_LIMIT,
  START_OPTIONS_API,
} from './constants'

/**
 * The declarations the Node options help shows, each named after the command it stands for.
 * Served by {@link nodeOptionsHelp} and parsed by a test with {@link nodeOptionsSchema}, so they cannot drift from the schema.
 */
export const NODE_OPTIONS_EXAMPLES = {
  'node --import remix/node-tsx server.ts': { imports: ['remix/node-tsx'] },
  'node --conditions=development ssr-dev.js': { conditions: ['development'] },
  'node --no-experimental-require-module check.cjs': {
    flags: ['--no-experimental-require-module'],
  },
  'node --experimental-test-module-mocks --import ./test/setup.ts --test …': {
    flags: ['--experimental-test-module-mocks'],
    imports: ['./test/setup.ts'],
  },
} as const

/**
 * Builds the `nodeOptions` section that `codebook://help/node-server`, `codebook://help/node-script` and the `nodeNative` part of `codebook://help/node-test` share.
 * Why it exists: the three runs take one declaration with one set of rules, so one text states it.
 * @param entry - What the run's own entry is, for the sentence about TypeScript: the servers and scripts declare a loader, a test does not.
 * @returns The JSON-serializable section.
 * @example nodeOptionsHelp('entry').examples['node --import remix/node-tsx server.ts'] // => { imports: ['remix/node-tsx'] }
 */
export function nodeOptionsHelp(entry: 'entry' | 'test') {
  return {
    minimumApi: START_OPTIONS_API,
    when: "Declare nodeOptions when the project's own command (a package.json script, its README) gives Node options before the file. Copy those options and add none.",
    fields: {
      imports: `--import modules in the order of the command, 1 to ${NODE_OPTION_LIST_LIMIT}: a package as its own files import it (remix/node-tsx, tsx, @swc-node/register/esm-register), or a file of the repository written from the folder the process runs in (./test/setup.ts, ../../scripts/raw-loader.mjs). Before the start Codebook asks the run's own Node where each one resolves, under the declared conditions and without loading it; a module that does not resolve, is no file or lies outside the repository by its real path is refused. In a script run with library, these modules get the checked-out build too; when one of them registers a loader, the library observation reads incomplete.`,
      conditions: `--conditions names, 1 to ${NODE_OPTION_LIST_LIMIT}, such as development.`,
      flags: `Named flags only: ${NODE_OPTION_FLAGS.join(' and ')}. Any other option (an inspector, --require, --env-file, --watch, --loader, a V8 flag) is refused: Codebook owns the debugger, and the rest reads files or takes free text. Leave --watch out, and tell the learner when an --env-file is left out, because the server then runs without its variables.`,
    },
    ...(entry === 'entry'
      ? {
          typescript:
            'A .ts entry behind a declared loader module needs loader "node" beside nodeOptions, else Codebook looks for the repository\'s own tsx. loader "node" without nodeOptions runs erasable TypeScript by Node 24\'s own type stripping. nodeOptions cannot be combined with loader "bun".',
        }
      : {}),
    shown:
      'The options are named where the command is: in the confirmation of a script run, in the start event or the run manifest, in the saved history and in the script replay of the library.',
    examples: NODE_OPTIONS_EXAMPLES,
  }
}
