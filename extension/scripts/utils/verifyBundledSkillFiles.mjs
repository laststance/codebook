import assert from 'node:assert/strict'

import {
  SKILL_ENTRY_MAX_BYTES,
  SKILL_REFERENCE_MAX_BYTES,
} from './packageConstants.mjs'

const SKILL_FOLDER = 'skills/codebook'
const SKILL_ENTRY = `${SKILL_FOLDER}/SKILL.md`
/** A packaged reference file of the skill, by its archive name; group 1 is its name inside `references/`. */
const PACKAGED_REFERENCE = /^extension\/skills\/codebook\/references\/(.+)$/
/** A reference the entry names, as `references/<name>.md`; group 1 is the name. */
const NAMED_REFERENCE = /\breferences\/([A-Za-z0-9_.-]+\.md)\b/g
/** Material no file of the skill may hold: a credential, a loopback address or a 64-hex identity that belongs to one session. */
const CONNECTION_LIKE_MATERIAL =
  /\b(?:Authorization\s*:|Bearer\s+\S+|https?:\/\/(?:127\.0\.0\.1|localhost)\b|[a-f0-9]{64}\b)/i
/** The placeholder the setup replaces with this installation's publisher path, whose folder holds the references; a copy of an entry without it names no folder. */
const PUBLISHER_PLACEHOLDER = '{{CODEBOOK_PUBLISHER_PATH}}'
/** Any setup placeholder (upper-case name in double braces); only the entry is copied and filled in, so one in a reference would reach the chat unfilled. Other double braces, such as JSX's `style={{ … }}`, are text. */
const SETUP_PLACEHOLDER = /\{\{[A-Z][A-Z0-9_]*\}\}/

/**
 * Checks the bundled Codebook skill of a VSIX: a short entry holding the setup's publisher placeholder plus the reference files it names, each within its size limit, none holding connection-like material or a setup placeholder.
 *
 * Why: every `/codebook` chat loads `SKILL.md` and reads a reference only when a request needs it, so a reference the entry does not name is never read, a name with no file sends the chat to a missing file, and a file over its limit is read only in part. Called by {@link verifyPackageContent} before its closed-inventory check, so a refusal names the skill file instead of only "extra entries".
 * @param entries - The archive's entries by name (`extension/...`), as {@link readVsixEntries} returns them.
 * @throws An assertion error that names the file and the limit, the missing reference or the material it found.
 * @example
 * verifyBundledSkillFiles(await readVsixEntries('codebook.vsix')) // passes for a VSIX of this checkout
 */
export function verifyBundledSkillFiles(entries) {
  const entryBytes = entries.get(`extension/${SKILL_ENTRY}`)
  assert.ok(entryBytes, `Missing package file: ${SKILL_ENTRY}`)
  const entry = entryBytes.toString('utf8')
  assert.match(
    entry,
    /^---\nname: codebook\ndescription: [^\n]+\nmetadata:\n  version: "\d+\.\d+\.\d+"\n---\n/,
    'Missing canonical versioned codebook skill.',
  )
  assert.ok(
    entryBytes.length <= SKILL_ENTRY_MAX_BYTES,
    `Bundled skill entry is over ${SKILL_ENTRY_MAX_BYTES} bytes: ${SKILL_ENTRY} holds ${entryBytes.length}.`,
  )
  // Without the placeholder, every setup copy (Cursor, Devin Desktop, Claude Code, Antigravity) names no folder that holds the references.
  assert.ok(
    entry.includes(PUBLISHER_PLACEHOLDER),
    `Bundled skill entry holds no setup placeholder ${PUBLISHER_PLACEHOLDER}, so a setup copy would name no skill folder: ${SKILL_ENTRY}`,
  )
  assert.doesNotMatch(
    entry,
    CONNECTION_LIKE_MATERIAL,
    `Bundled skill contains connection-like or temporary identity material: ${SKILL_ENTRY}`,
  )
  const named = new Set(
    [...entry.matchAll(NAMED_REFERENCE)].map((match) => match[1]),
  )
  const packaged = new Map()
  for (const [name, content] of entries) {
    const reference = PACKAGED_REFERENCE.exec(name)?.[1]
    if (reference) packaged.set(reference, content)
  }
  // A name with no file: the chat would be sent to read a reference this VSIX lacks.
  for (const name of named)
    assert.ok(
      packaged.has(name),
      `SKILL.md names a reference the package lacks: ${SKILL_FOLDER}/references/${name}`,
    )
  for (const [name, content] of packaged) {
    const path = `${SKILL_FOLDER}/references/${name}`
    // A file with no name: no chat is ever told to read it.
    assert.ok(
      named.has(name),
      `Bundled skill reference that SKILL.md does not name: ${path}`,
    )
    assert.ok(
      content.length <= SKILL_REFERENCE_MAX_BYTES,
      `Bundled skill reference is over ${SKILL_REFERENCE_MAX_BYTES} bytes: ${path} holds ${content.length}.`,
    )
    const text = content.toString('utf8')
    const placeholder = SETUP_PLACEHOLDER.exec(text)?.[0]
    assert.equal(
      placeholder,
      undefined,
      `Bundled skill reference holds a setup placeholder (${placeholder}), which only SKILL.md may hold: ${path}`,
    )
    assert.doesNotMatch(
      text,
      CONNECTION_LIKE_MATERIAL,
      `Bundled skill contains connection-like or temporary identity material: ${path}`,
    )
  }
}
