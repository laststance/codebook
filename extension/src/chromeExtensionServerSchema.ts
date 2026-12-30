import { z } from 'zod'

import {
  addNodeLoaderIssue,
  nodeEntrySchema,
  nodePackageFolderSchema,
  nodeServerPortSchema,
} from './nodeLaunchSchemas'

/**
 * The optional `apiServer` declaration of a chrome-extension run (MCP API 1.80): the extension's own Node server in the same repository, which Codebook starts before Chrome, so that a stop in it pauses while it answers a request of the extension.
 *
 * It has the launch fields of a page run's `apiServer` ({@link apiServerDeclarationSchema}) and no `proxyPaths`, since an extension calls its server directly. Read by {@link chromeExtensionConfigSchema}.
 * @example
 * extensionServerSchema.parse({ packageRoot: 'server', entry: 'src/index.ts', port: 4100 }) // => the same object
 */
export const extensionServerSchema = z
  .strictObject({
    packageRoot: nodePackageFolderSchema,
    entry: nodeEntrySchema,
    loader: z
      .enum(['tsx', 'ts-node', 'node'])
      .optional()
      .describe(
        'How node runs the entry: "tsx" or "ts-node" through the repository\'s own one, "node" for a JavaScript entry. Defaults from the entry\'s extension: tsx for TypeScript.',
      ),
    port: nodeServerPortSchema,
  })
  .superRefine(addNodeLoaderIssue)

export type ExtensionServerDeclaration = z.infer<typeof extensionServerSchema>
