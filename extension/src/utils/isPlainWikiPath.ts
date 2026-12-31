import { isAbsolute } from 'node:path'

/**
 * Tells whether a path of a Wiki's manifest is in its plain form, the publisher's own rule: relative, without a backslash or a control character, and without an empty, `.` or `..` part. A file has one plain path, so a list of plain paths cannot name it twice by spelling.
 * Called by {@link readDeepWikiManifest} for the indexed sources, and by {@link findWikiUpdateStartBlock} for the published files.
 * @param path - The path as the manifest holds it.
 * @example isPlainWikiPath('./src/a.ts') // => false
 */
export const isPlainWikiPath = (path: string): boolean =>
  !isAbsolute(path) &&
  // The publisher refuses exactly these characters: a backslash and every control character.
  !/[\\\x00-\x1f]/.test(path) &&
  !path.split('/').some((part) => ['', '.', '..'].includes(part))
