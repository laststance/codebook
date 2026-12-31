import type { BundleSource } from '../repositoryBundle'

import { placedTextOf } from './placedText'
import { lineAt } from './sourcePlaces'

/**
 * Gives the text of a stop's own module, at the places it has in the script that ran.
 *
 * Why it exists: a Turbopack script holds many modules, those of other files among them. Nobody who reads the evidence of a stop, or asks for its script, needs their code. What stood in front is left out as empty lines and spaces, so that the module's map and the paused place still fit.
 * Called where a stop's module is archived or shown, and before the names of its variables are read. A script with one module is given as it stands.
 * @param bundle - What the stop was sealed from.
 * @returns The text.
 * @example
 * ownModuleText({ …bundle, javascript: 'a()\n;b()', ownPart: { start: 5, end: 8 } }) // => '\n b()'
 */
export function ownModuleText({
  javascript,
  ownPart,
}: Pick<BundleSource, 'javascript' | 'ownPart'>): string {
  if (!ownPart) return javascript
  const { start, end } = ownPart
  const { lineStarts } = placedTextOf(javascript)
  const line = lineAt(lineStarts, start)
  return [
    '\n'.repeat(line),
    ' '.repeat(start - lineStarts[line]!),
    javascript.slice(start, end),
  ].join('')
}
