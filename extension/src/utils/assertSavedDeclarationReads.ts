import { StudyError } from '../errors'
import {
  nodeServerConfigSchema,
  type NodeServerConfiguration,
} from '../nodeServerConfigSchemas'

import { describeNodeServerConfigurationIssues } from './describeNodeServerConfigurationIssues'
import { maskNodeServerConfiguration } from './maskNodeServerConfiguration'

/** How much of an issue's path names the request it is about: `additionalRequests` and its place. */
const REQUEST_PATH_PARTS = 2

const EXPECTED =
  'expected a request that still reads once its saved copy hides every secret, or the run would have no replay: a {{name}}, or what carries declares, is lost there. Write each name of a JSON object once, each name in the query as plain letters and digits, and no password of this declaration inside a name or a field of carries.'

/**
 * Refuses the start of a node-server run that takes a plain value or a token of an earlier answer when its saved declaration would not read by the same rules.
 *
 * Why it exists: the history keeps the declaration with its secrets hidden and reads it by the schema of a declaration. Hiding can take a placeholder away (the first of two equal names, the value of a query name nobody can decode, a password that stands inside the placeholder's name or inside the field of a value or a token), and the run would then go on without a history and without a reason a chat understands. Called by {@link StudyService.start} behind {@link assertPlaceholdersDeclared}; a declaration with neither is started as before.
 * @param configuration - The parsed declaration.
 * @throws `INVALID_CONFIGURATION` that names the request and what to write in another way.
 * @example assertSavedDeclarationReads(configurationWith({ body: '{"id":"{{id}}","id":"a"}' })) // throws 'configuration.additionalRequests[0]: expected a request that still reads …'
 */
export function assertSavedDeclarationReads(
  configuration: NodeServerConfiguration,
): void {
  const namesFields = configuration.additionalRequests?.some(
    ({ carries }) =>
      carries?.values !== undefined || carries?.token !== undefined,
  )
  if (!namesFields) return
  const [issue] =
    nodeServerConfigSchema.safeParse(maskNodeServerConfiguration(configuration))
      .error?.issues ?? []
  if (!issue) return
  throw new StudyError(
    'INVALID_CONFIGURATION',
    describeNodeServerConfigurationIssues([
      {
        code: 'custom',
        path: issue.path.slice(0, REQUEST_PATH_PARTS),
        message: EXPECTED,
      },
    ]),
  )
}
