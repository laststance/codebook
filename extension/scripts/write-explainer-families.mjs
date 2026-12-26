// Writes src/explainerFamilies.ts: what the extension has to know of the Explainer Patterns a Wiki page can hold.
//
// Why: the patterns are drawn by the skill's publisher, whose modules the extension cannot import. The setup checks that their files
// are installed, and the question guide reads which files a figure cites. Both read the written file, so a new pattern or a new family
// is entered in one list alone, skills/codebook/explainer-families.mjs.
//
//   node scripts/write-explainer-families.mjs          writes the file
//   node scripts/write-explainer-families.mjs --check  exits 1 when the file is not the one this script would write
import { readFile, writeFile } from 'node:fs/promises'

import {
  EXPLAINER_KINDS,
  EXPLAINER_MODULES,
  EXPLAINER_REFERENCES,
} from '../skills/codebook/explainer-families.mjs'

const WRITTEN_FILE = new URL('../src/explainerFamilies.ts', import.meta.url)
/** The fewest characters a form has, as JSON, that gets a name of its own where it stands more than once. */
const SHARED_FORM_MIN_CHARS = 60

/** Whether a form is that of a value that is not looked into. Called by {@link printedForms}. @example isPlain({}) // => true */
const isPlain = (form) => Object.keys(form).length === 0

/**
 * Prints the forms of all kinds as constants: a form that stands in several places is printed once and named where it stands.
 * Called by {@link explainerFamiliesText}.
 * @param {[string, object][]} forms - Each kind with the form of its record.
 * @returns {string} The code: the shared forms, then the forms of the kinds.
 * @example
 * printedForms([['a', { fields: { id: {} } }]]) // => 'export const WIKI_FIGURE_FORMS … = {\n  a: { fields: { id: {} } },\n}\n'
 */
function printedForms(forms) {
  const counts = new Map()
  const count = (form) => {
    if (typeof form !== 'object') return
    const text = JSON.stringify(form)
    counts.set(text, (counts.get(text) ?? 0) + 1)
    // What stands in a form that was met before is printed with it.
    if (counts.get(text) === 1) Object.values(form).forEach(count)
  }
  forms.forEach(([, form]) => count(form))
  const names = new Map()
  const shared = []
  const printed = (form, indent) => {
    if (isPlain(form)) return '{}'
    const text = JSON.stringify(form)
    if (names.has(text)) return names.get(text)
    // An object whose fields are all plain values stands on one line.
    if (form.fields && Object.values(form.fields).every(isPlain))
      return `{ fields: { ${Object.keys(form.fields)
        .map((name) => `${name}: {}`)
        .join(', ')} } }`
    const body = (inner) =>
      `{\n${Object.entries(form)
        .map(
          ([name, nested]) =>
            `${inner}  ${/^\w+$/.test(name) ? name : `'${name}'`}: ${printed(nested, `${inner}  `)},`,
        )
        .join('\n')}\n${inner}}`
    if (counts.get(text) < 2 || text.length < SHARED_FORM_MIN_CHARS)
      return body(indent)
    const code = body('')
    const name = `SHARED_${names.size + 1}`
    names.set(text, name)
    shared.push(`const ${name} = ${code}\n`)
    return name
  }
  const kinds = forms.map(
    ([kind, form]) => `  '${kind}': ${printed(form, '  ')},\n`,
  )
  return `${shared.join('')}
/** Each kind of figure a Wiki page can hold, with what this version knows of its record. */
export const WIKI_FIGURE_FORMS: Readonly<Record<string, WikiFigureForm>> = {
${kinds.join('')}}
`
}

/**
 * Prints the file.
 * Called below and by the test that holds the written file equal to it.
 * @returns {string} The text of `src/explainerFamilies.ts`.
 * @example
 * explainerFamiliesText().startsWith('// Written by scripts/write-explainer-families.mjs') // => true
 */
export function explainerFamiliesText() {
  const listed = (names) => names.map((name) => `  '${name}',\n`).join('')
  return `// Written by scripts/write-explainer-families.mjs from skills/codebook/explainer-families.mjs. Do not edit: run that script.

/**
 * What this version knows of one place of a figure's record; a list has the form of its items.
 * - \`fields\`: an object with these fields and no others
 * - \`named\`: an object whose names the author chose, all of one form
 * - \`byType\`: an object that names its form in \`type\`
 * - none of them: a value that is not looked into
 */
export type WikiFigureForm = {
  readonly fields?: Readonly<Record<string, WikiFigureForm>>
  readonly named?: WikiFigureForm
  readonly byType?: Readonly<Record<string, WikiFigureForm>>
}

/** The modules of the skill that draw the figures of a Wiki page, by their names in \`skills/codebook\`. */
export const WIKI_FIGURE_MODULES: readonly string[] = [
${listed(EXPLAINER_MODULES)}]
/** The reference files that tell a chat how to choose and to write a figure of a Wiki page, by their names in the skill's \`references\` folder. */
export const WIKI_FIGURE_REFERENCES: readonly string[] = [
${listed(EXPLAINER_REFERENCES)}]

${printedForms([...EXPLAINER_KINDS].map(([kind, { form }]) => [kind, form]))}`
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const text = explainerFamiliesText()
  if (process.argv.includes('--check')) {
    const isCurrent = (await readFile(WRITTEN_FILE, 'utf8')) === text
    console.log(
      isCurrent
        ? 'src/explainerFamilies.ts is current.'
        : 'src/explainerFamilies.ts is not current. Fix: node scripts/write-explainer-families.mjs',
    )
    process.exitCode = isCurrent ? 0 : 1
  } else await writeFile(WRITTEN_FILE, text)
}
