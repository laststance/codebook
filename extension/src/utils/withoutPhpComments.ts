import { phpRegionsOf } from './phpRegionsOf'

/**
 * Takes the comments out of a PHP file.
 *
 * Why it exists: a search for a word of the code has to pass over what somebody wrote about the code. A text in quotes stays: it can hold a template.
 * Called by {@link usesLaravelVite}.
 * @param text - The file, or its beginning.
 * @returns The rest, with one blank where a comment stood.
 * @example withoutPhpComments("<?php run('a'); # b") // => "<?php run('a');  "
 */
export function withoutPhpComments(text: string): string {
  let kept = ''
  let from = 0
  for (const { start, end, kind } of phpRegionsOf(text)) {
    if (kind !== 'comment') continue
    kept += `${text.slice(from, start)} `
    from = end
  }
  return kept + text.slice(from)
}
