import { z } from 'zod'

import {
  NODE_OPTION_CONDITION_LIMIT_CHARS,
  NODE_OPTION_FLAGS,
  NODE_OPTION_IMPORT_LIMIT_CHARS,
  NODE_OPTION_LIST_LIMIT,
  START_OPTIONS_API,
} from './constants'
import { nodeImportSpecifierProblem } from './utils/nodeImportSpecifierProblem'

/** A condition name of package `exports`: letters, digits, `.`, `_` and `-`, never an option of its own. */
const CONDITION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Refuses a repeated entry: Node would load or set it once, so the second one is a mistake in the declaration. */
const isWithoutRepeats = (values: readonly string[]): boolean =>
  new Set(values).size === values.length

const LIST_TEXT = `expected 1 to ${NODE_OPTION_LIST_LIMIT} entries.`
const REPEAT_TEXT = 'expected every entry once.'

/**
 * The optional `nodeOptions` declaration of a `node-server`, `node-script` or `node-test` (`adapter: "node-native"`) configuration (MCP API 1.64): the start options of Node that the project's own command writes before its file.
 * A closed set on purpose: nothing in it moves the debugger, loads code from outside the checkout or is a free text. Where each import lies is checked at the start ({@link resolveNodeOptions}).
 * Read by {@link nodeServerConfigSchema}, {@link nodeScriptConfigSchema}, {@link nodeTestConfigSchema} and the headers of their saved histories.
 * @example
 * nodeOptionsSchema.parse({ imports: ['remix/node-tsx'] }) // => same object, for `node --import remix/node-tsx server.ts`
 * nodeOptionsSchema.parse({ conditions: ['development'] }) // => same object, for `node --conditions=development ssr-dev.js`
 */
export const nodeOptionsSchema = z
  .strictObject({
    imports: z
      .array(
        z
          .string()
          .max(NODE_OPTION_IMPORT_LIMIT_CHARS)
          .superRefine((specifier, context) => {
            const message = nodeImportSpecifierProblem(specifier)
            if (message) context.addIssue({ code: 'custom', message })
          }),
      )
      .min(1, LIST_TEXT)
      .max(NODE_OPTION_LIST_LIMIT, LIST_TEXT)
      .refine(isWithoutRepeats, REPEAT_TEXT)
      .optional()
      .describe(
        'The modules of --import, in the order of the command: a package ("tsx", "remix/node-tsx", "@swc-node/register/esm-register") or a file of the repository relative to the folder the process runs in ("./test/setup.ts", "../../scripts/raw-loader.mjs"). Node resolves each one before the start; one that lies outside the repository by its real path is refused.',
      ),
    conditions: z
      .array(
        z
          .string()
          .max(NODE_OPTION_CONDITION_LIMIT_CHARS)
          .regex(
            CONDITION_NAME,
            'expected a condition name such as "development".',
          ),
      )
      .min(1, LIST_TEXT)
      .max(NODE_OPTION_LIST_LIMIT, LIST_TEXT)
      .refine(isWithoutRepeats, REPEAT_TEXT)
      .optional()
      .describe(
        'The names of --conditions (-C), for example ["development"] for node --conditions=development.',
      ),
    flags: z
      .array(
        z.enum(NODE_OPTION_FLAGS, {
          error: `expected ${NODE_OPTION_FLAGS.join(' or ')}.`,
        }),
      )
      .min(1, LIST_TEXT)
      .refine(isWithoutRepeats, REPEAT_TEXT)
      .optional()
      .describe(
        `The named flags of the command that Codebook hands on: ${NODE_OPTION_FLAGS.join(' and ')}. Any other flag is refused.`,
      ),
  })
  .refine(
    ({ imports, conditions, flags }) =>
      imports !== undefined || conditions !== undefined || flags !== undefined,
    'expected imports, conditions or flags; leave nodeOptions out when none is needed.',
  )
  .describe(
    `Optional (API ${START_OPTIONS_API}): the start options the project's own command gives Node before its file, for example { "imports": ["remix/node-tsx"] } for node --import remix/node-tsx server.ts. Copy them from that command; declare none it does not have.`,
  )

/** The parsed `nodeOptions` declaration. */
export type NodeOptionsDeclaration = z.infer<typeof nodeOptionsSchema>
