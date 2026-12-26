import assert from 'node:assert/strict'

import { EXPLAINER_REFERENCES } from '../../skills/codebook/explainer-families.mjs'

import {
  SKILL_ENTRY_MAX_BYTES,
  SKILL_REFERENCE_MAX_BYTES,
} from './packageConstants.mjs'

const SKILL_FOLDER = 'skills/codebook'
const SKILL_ENTRY = `${SKILL_FOLDER}/SKILL.md`
/** The front matter the entry opens with: the skill's name, a one-line description and its three-part version. */
const CANONICAL_FRONT_MATTER =
  /^---\nname: codebook\ndescription: [^\n]+\nmetadata:\n  version: "\d+\.\d+\.\d+"\n---\n/
/** The folder of the skill's reference files, as the entry writes it before a reference's name. */
const REFERENCE_FOLDER = 'references/'
/** The reference file that lists the patterns: its table names the file of each family, so the entry has to name this one alone. */
const PATTERNS_REFERENCE = `${REFERENCE_FOLDER}explainer-patterns.md`
/** Every `references/` the entry writes as a folder name of its own: not the end of a longer word or folder name (`preferences/`, `~/Library/Preferences/`, `cross-references/`) and not a folder deeper in a path (`docs/references/`). An `_` before it opens Markdown emphasis (`_references/missing.md_`), so that one counts. */
const WRITTEN_REFERENCE_FOLDER = /(?<![A-Za-z0-9/-])references\//g
/** A packaged reference file of the skill, by its archive name; group 1 is its path as the entry names it (`references/deepwiki.md`). */
const PACKAGED_REFERENCE = /^extension\/skills\/codebook\/(references\/.+)$/
/** A Markdown code span: a run of backticks, its text, then a run of the same length; group 2 is the text between them, whole, so `references/deepwiki.md.` and `references/deepwiki.md/notes.md` stay what they are. */
const CODE_SPAN = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g
/**
 * Material no file of the skill may hold: a credential, a `Cookie:` or `Set-Cookie:` header with a value (a browser session's cookie, as an HTTP capture writes it), a loopback address (IPv6 `[::1]` too), a WebSocket URL (a debugger's or dev server's endpoint) or a 64-hex identity that belongs to one session.
 * The bracketed host opens with `[`, so it stands outside the word boundary the other forms start with.
 */
const CONNECTION_LIKE_MATERIAL =
  /\b(?:Authorization\s*:|Bearer\s+\S+|(?:Set-)?Cookie[ \t]*:[ \t]*\S|https?:\/\/(?:127\.0\.0\.1|localhost)\b|wss?:\/\/[A-Za-z0-9[]|[a-f0-9]{64}\b)|\[::1\]/i
/** The placeholder the setup replaces with this installation's publisher path, whose folder holds the references; a copy of an entry without it names no folder. */
const PUBLISHER_PLACEHOLDER = '{{CODEBOOK_PUBLISHER_PATH}}'
/** Any setup placeholder (upper-case name in double braces); only `SKILL.md` may hold {@link PUBLISHER_PLACEHOLDER}, and references may hold none, because an unknown placeholder would reach the chat unfilled. Other double braces, such as JSX's `style={{ … }}`, are text. */
const SETUP_PLACEHOLDER = /\{\{[A-Z][A-Z0-9_]*\}\}/
/** Global variant of {@link SETUP_PLACEHOLDER} for auditing every placeholder token in `SKILL.md`. */
const SETUP_PLACEHOLDER_ALL = /\{\{[A-Z][A-Z0-9_]*\}\}/g
/** Every refusal of the skill check, by kind: a fixed sentence that {@link requireSkillFile} ends with the file's path, so no refusal can carry text read from a file. */
const SKILL_FILE_REFUSALS = Object.freeze({
  missingEntry: 'Missing package file',
  entryFrontMatter: 'Missing canonical versioned codebook skill',
  entryOverLimit: `Bundled skill entry is over ${SKILL_ENTRY_MAX_BYTES} bytes`,
  entryWithoutPublisherPlaceholder: `Bundled skill entry holds no setup placeholder ${PUBLISHER_PLACEHOLDER}, so a setup copy would name no skill folder`,
  entryUnknownPlaceholder: `Bundled skill entry holds an unknown setup placeholder other than ${PUBLISHER_PLACEHOLDER}`,
  connectionMaterial:
    'Bundled skill contains connection-like or temporary identity material',
  looseReference: `Bundled skill entry writes ${REFERENCE_FOLDER} other than at the start of a backticked reference name`,
  unknownReference: 'Bundled skill entry names a reference the package lacks',
  unnamedReference: 'Bundled skill reference that SKILL.md does not name',
  referenceOverLimit: `Bundled skill reference is over ${SKILL_REFERENCE_MAX_BYTES} bytes`,
  emptyReference: 'Bundled skill reference is empty',
  referencePlaceholder:
    'Bundled skill reference holds a setup placeholder, which only SKILL.md may hold',
})

/**
 * Refuses a skill file unless its check holds, with the fixed sentence of the refusal's kind and the file's path, nothing else.
 *
 * Why: `check-package.mjs` prints the error into the CI log, so a refusal must never carry a file's text (a credential, a session identity or a token pasted after `references/`); taking only these two values makes that structural, and `actual` stays a boolean for the same reason. Called by {@link verifyBundledSkillFiles} for every check.
 * @param holds - Whether the check passed; anything but `true` refuses.
 * @param file - The file's path in the archive's skill folder (`skills/codebook/...`), from the archive's entry names, never from a file's text.
 * @param kind - The kind of refusal, a key of {@link SKILL_FILE_REFUSALS}.
 * @throws An assertion error whose message is `<the kind's sentence>: <file>` and whose `actual` is `false`.
 * @example
 * requireSkillFile(false, 'skills/codebook/references/deepwiki.md', 'emptyReference') // throws "Bundled skill reference is empty: skills/codebook/references/deepwiki.md"
 */
function requireSkillFile(holds, file, kind) {
  assert.ok(holds === true, `${SKILL_FILE_REFUSALS[kind]}: ${file}`)
}

/**
 * Reads the reference names the entry gives a chat: each backticked token that starts with `references/`, whole.
 *
 * Why: a chat opens the path it reads, so a name counts only when the whole token is a packaged path; a longer token (`references/deepwiki.md/notes.md`, `references/deepwiki.md.`) names another file, and a `references/` outside such a token names none the check can compare. Called by {@link verifyBundledSkillFiles}.
 * @param entry - The text of `SKILL.md`.
 * @returns
 * - `names`: the tokens, in order, repeats kept
 * - `allBackticked`: whether every `references/` the entry writes as a folder name of its own ({@link WRITTEN_REFERENCE_FOLDER}) starts one of them
 * @example
 * readNamedReferences('Read `references/deepwiki.md`, then `references/deepwiki.md`.') // => { names: ['references/deepwiki.md', 'references/deepwiki.md'], allBackticked: true }
 * readNamedReferences('Read references/deepwiki.md.') // => { names: [], allBackticked: false }
 * readNamedReferences('Settings sit in ~/Library/Preferences/.') // => { names: [], allBackticked: true }
 */
function readNamedReferences(entry) {
  const names = [...entry.matchAll(CODE_SPAN)]
    .map((span) => span[2])
    .filter((token) => token.startsWith(REFERENCE_FOLDER))
  const written = entry.match(WRITTEN_REFERENCE_FOLDER)?.length ?? 0
  return { names, allBackticked: names.length === written }
}

/**
 * Checks the bundled Codebook skill of a VSIX: a short entry holding the setup's publisher placeholder plus the reference files it names, each by a backticked token equal to its whole path, each within its size limit, none empty, none holding connection-like material or a setup placeholder.
 *
 * Why: every `/codebook` chat loads `SKILL.md` and reads a reference only when a request needs it, so a reference that neither the entry nor, for a family of figures, the list of patterns names is never read, a name with no file sends the chat to a missing file, and a file over its limit is read only in part. Called by {@link verifyPackageContent} before its closed-inventory check, so a refusal names the skill file instead of only "extra entries".
 * Every check refuses through {@link requireSkillFile}, whose message is a fixed sentence and the file's path: `check-package.mjs` prints the error into the CI log, so a matched placeholder, a refused credential or a name read from the entry would reach it.
 * @param entries - The archive's entries by name (`extension/...`), as {@link readVsixEntries} returns them.
 * @throws An assertion error that names the file and the kind of refusal (over the limit, a missing, loose or unnamed reference, an empty file, connection material or a placeholder), never the file's text.
 * @example
 * verifyBundledSkillFiles(await readVsixEntries('codebook.vsix')) // passes for a VSIX of this checkout
 */
export function verifyBundledSkillFiles(entries) {
  const entryBytes = entries.get(`extension/${SKILL_ENTRY}`)
  requireSkillFile(entryBytes !== undefined, SKILL_ENTRY, 'missingEntry')
  const entry = entryBytes.toString('utf8')
  requireSkillFile(
    CANONICAL_FRONT_MATTER.test(entry),
    SKILL_ENTRY,
    'entryFrontMatter',
  )
  requireSkillFile(
    entryBytes.length <= SKILL_ENTRY_MAX_BYTES,
    SKILL_ENTRY,
    'entryOverLimit',
  )
  requireSkillFile(
    !CONNECTION_LIKE_MATERIAL.test(entry),
    SKILL_ENTRY,
    'connectionMaterial',
  )
  // Without the placeholder, every setup copy (Cursor, Devin Desktop, Claude Code, Antigravity) names no Wiki publisher path.
  requireSkillFile(
    entry.includes(PUBLISHER_PLACEHOLDER),
    SKILL_ENTRY,
    'entryWithoutPublisherPlaceholder',
  )
  // Setup substitutes only PUBLISHER_PLACEHOLDER in SKILL.md; any other uppercase double-brace placeholder would reach chat unfilled.
  const entryPlaceholders = entry.match(SETUP_PLACEHOLDER_ALL) ?? []
  requireSkillFile(
    entryPlaceholders.every(
      (placeholder) => placeholder === PUBLISHER_PLACEHOLDER,
    ),
    SKILL_ENTRY,
    'entryUnknownPlaceholder',
  )
  const packaged = new Map()
  for (const [name, content] of entries) {
    const reference = PACKAGED_REFERENCE.exec(name)?.[1]
    if (reference) packaged.set(reference, content)
  }
  const { names, allBackticked } = readNamedReferences(entry)
  // A `references/` outside a backticked name, or inside one after other text, names a path this check cannot compare.
  requireSkillFile(allBackticked, SKILL_ENTRY, 'looseReference')
  // A name with no file, a longer one included: the chat would be sent to read a reference this VSIX lacks.
  requireSkillFile(
    names.every((name) => packaged.has(name)),
    SKILL_ENTRY,
    'unknownReference',
  )
  // A family's file is named where the chat chooses its pattern.
  const familyNames = readNamedReferences(
    packaged.get(PATTERNS_REFERENCE)?.toString('utf8') ?? '',
  ).names.filter((name) =>
    EXPLAINER_REFERENCES.includes(name.slice(REFERENCE_FOLDER.length)),
  )
  for (const [name, content] of packaged) {
    const path = `${SKILL_FOLDER}/${name}`
    // A file with no name: no chat is ever told to read it.
    requireSkillFile(
      names.includes(name) || familyNames.includes(name),
      path,
      'unnamedReference',
    )
    requireSkillFile(
      content.length <= SKILL_REFERENCE_MAX_BYTES,
      path,
      'referenceOverLimit',
    )
    const text = content.toString('utf8')
    // A file of whitespace alone gives the chat no rules to follow.
    requireSkillFile(text.trim() !== '', path, 'emptyReference')
    // Connection material first: a session identity in double braces is also a placeholder, and it must be refused as what it is.
    requireSkillFile(
      !CONNECTION_LIKE_MATERIAL.test(text),
      path,
      'connectionMaterial',
    )
    requireSkillFile(
      !SETUP_PLACEHOLDER.test(text),
      path,
      'referencePlaceholder',
    )
  }
}
