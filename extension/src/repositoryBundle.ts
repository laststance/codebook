import { z } from 'zod'

import {
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  REPOSITORY_MAP_LIMIT_BYTES,
  REPOSITORY_SOURCE_LIMIT_BYTES,
} from './constants'

// The configured browser adapter supports flat v3 maps with retained originals and an empty source root.
export const mapSchema = z.object({
  version: z.literal(3),
  file: z.string().default(''),
  sources: z.array(z.string()).min(1),
  sourcesContent: z.array(z.string()),
  names: z.array(z.string()),
  mappings: z.string().min(1),
  sourceRoot: z.literal('').default(''),
  sections: z.never().optional(),
})
/** A sealed bundle: the script a stop runs in, its map and the original text, each within its byte limit. Parsed by {@link createBundleVerifier}. */
export const bundleSchema = z.strictObject({
  sourcePath: z.string().min(1),
  mapSource: z.string().min(1),
  scriptUrl: z.string().min(1),
  source: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value) <= REPOSITORY_SOURCE_LIMIT_BYTES,
      'Original exceeds byte limit',
    ),
  javascript: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value) <= REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
      'JavaScript exceeds byte limit',
    ),
  sourceMap: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value) <= REPOSITORY_MAP_LIMIT_BYTES,
      'Map exceeds byte limit',
    ),
  chunkPath: z.string(),
  chunkHash: z.string().regex(/^[a-f\d]{64}$/),
  // An inline page script: where its text starts in the page (zero-based), because the browser reports its positions in the whole page's coordinates while `javascript` holds the script text alone.
  scriptStart: z
    .strictObject({
      line: z.number().int().min(0),
      column: z.number().int().min(0),
    })
    .optional(),
  // A Turbopack script holds many modules: where the stop's own one stands in `javascript`. The map is that module's alone, and only that piece is archived and shown.
  ownPart: z
    .strictObject({
      start: z.number().int().min(0),
      end: z.number().int().min(0),
    })
    .optional(),
  // When true (Vite served modules whose hires boundary maps emit mappings inside multiline block comments), the bundle verifier also excludes interior positions of multiline `/* … */` comments.
  strictCommentPositions: z.boolean().optional(),
})
/** One bundle that {@link bundleSchema} accepts. */
export type BundleSource = z.infer<typeof bundleSchema>
