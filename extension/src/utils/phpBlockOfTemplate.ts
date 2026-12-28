import type { OneBasedLine } from '../domainTypes'

import { phpRegionsOf } from './phpRegionsOf'

/** A file that Laravel reads as a template, although its name ends like one PHP runs. */
const BLADE_TEMPLATE = /\.blade\.php$/
/** The first PHP of a file that is no printed value. */
const OPENING = /<\?php(?=\s|$)/i
/** What may stand before the PHP a template begins with: blanks, a byte order mark, comments of Blade and of the page. */
const NOTHING_SHOWN = /^(?:\s|\uFEFF|\{\{--[^]*?--\}\}|<!--[^]*?-->)*$/
/** A class without a name, which is what a component written into its template is. */
const CLASS_WITHOUT_NAME = /\bnew\b[^;{]*?\bclass\b/

/** The PHP a template begins with: its text from the opening tag to before the closing one, and the lines from tag to tag. */
type TemplatePhp = {
  text: string
  first: OneBasedLine
  last: OneBasedLine
}

/** Whether a file is a Blade template. Called wherever a line of one is treated apart. @example isBladeTemplate('resources/views/home.blade.php') // => true */
export function isBladeTemplate(path: string): boolean {
  return BLADE_TEMPLATE.test(path)
}

/** The number of the line a place of a text is on. */
function lineAt(text: string, index: number): OneBasedLine {
  return text.slice(0, index).split('\n').length
}

/**
 * Finds the PHP that a template begins with.
 *
 * Why it exists: Laravel runs a compiled copy of a template, but the PHP a component is written in at the top of its template (Volt, Livewire 4, the settings of a Folio page) runs as it stands there, line for line. So a stop can stand in it, and nowhere else in the file. PHP further down belongs to the template, unless it is the class of a component.
 * Called by {@link checkPhpStopLines} and {@link LivewireClassCopies}, also for the class file of a component that has a folder of its own.
 *
 * @param text - The whole file.
 * @returns Nothing for a file without such PHP. A `?>` in a text or a comment does not end it, as PHP reads it.
 * @example phpBlockOfTemplate('<?php\nnew class extends Component {}\n?>\n<div />') // => { text: '<?php\nnew class extends Component {}\n', first: 1, last: 3 }
 */
export function phpBlockOfTemplate(text: string): TemplatePhp | undefined {
  const start = text.search(OPENING)
  if (start === -1) return undefined
  const fromTag = text.slice(start)
  // The first region is the opening tag; the code ends where the page goes on.
  const end =
    phpRegionsOf(fromTag)
      .slice(1)
      .find((region) => fromTag.startsWith('?>', region.start))?.start ??
    fromTag.length
  const php = fromTag.slice(0, end)
  return NOTHING_SHOWN.test(text.slice(0, start)) ||
    CLASS_WITHOUT_NAME.test(php)
    ? {
        text: php,
        first: lineAt(text, start),
        last: lineAt(text, start + end),
      }
    : undefined
}
