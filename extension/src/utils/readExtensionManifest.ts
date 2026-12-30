import { createHash, createPublicKey } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { StudyError } from '../errors'

import { parseJsonText } from './parseJsonText'

/** One parsed `manifest.content_scripts` entry (Manifest V3). */
export interface ExtensionContentScriptEntry {
  matches: readonly string[]
  excludeMatches: readonly string[]
  includeGlobs: readonly string[]
  excludeGlobs: readonly string[]
  /** Script paths relative to the extension root without a leading `./` or `/`. */
  js: readonly string[]
  runAt: 'document_start' | 'document_end' | 'document_idle'
  world: 'ISOLATED' | 'MAIN'
  allFrames: boolean
}

/** What a run needs from an extension's manifest.json. */
export interface ExtensionManifest {
  /** The name Chrome shows: a name that points to a translation is read in the extension's own default language. */
  name: string
  /** The manifest's `version`. */
  version: string
  permissions: readonly string[]
  hostPermissions: readonly string[]
  /** `optional_permissions`: a trusted click can grant them with `chrome.permissions.request`, so they count like `permissions`. */
  optionalPermissions: readonly string[]
  /** `optional_host_permissions`, counted like `host_permissions`. */
  optionalHostPermissions: readonly string[]
  /** `content_scripts`, in manifest order (CSS-only entries are kept so their `matches` still participate in permission checks). */
  contentScripts: readonly ExtensionContentScriptEntry[]
  /** Whether the manifest declares a button in the toolbar (`action`), with or without a popup. */
  hasAction: boolean
  /** `action.default_popup` as an address relative to the extension root, without a leading `./` or `/`; it may carry a query and a fragment ({@link splitExtensionPageAddress}). */
  popupPath?: string
  /** `background.service_worker`, relative to the extension root. */
  workerPath?: string
  /** `module` when `background.type` is `module`, else `classic`. */
  workerType: 'classic' | 'module'
  /** The manifest's `key`, validated as a public key. */
  key?: string
  /** SHA-256 of the manifest's bytes (ER20). */
  sha256: string
}

const MANIFEST_UNREADABLE_MESSAGE = 'The manifest.json could not be read.'

/** Narrows a parsed JSON value to a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Keeps only the strings of a manifest list; anything else reads as an empty list. */
function stringList(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

/** Strips a leading `./` or `/` so a manifest path reads relative to the extension root. */
function relativeToRoot(manifestPath: string): string {
  return manifestPath.replace(/^(?:\.\/|\/)+/, '')
}

/** Reads an optional manifest path field: a non-empty string or nothing. */
function optionalPath(value: unknown): string | undefined {
  return typeof value === 'string' && value !== ''
    ? relativeToRoot(value)
    : undefined
}

/** Parses `manifest.content_scripts` entries, ignoring non-object items while normalizing script paths relative to the extension root. */
function parseContentScripts(
  value: unknown,
): readonly ExtensionContentScriptEntry[] {
  if (!Array.isArray(value)) return []
  const entries: ExtensionContentScriptEntry[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const runAt =
      item.run_at === 'document_start' || item.run_at === 'document_end'
        ? item.run_at
        : 'document_idle'
    const world = item.world === 'MAIN' ? 'MAIN' : 'ISOLATED'
    const js = stringList(item.js)
      .filter((entry) => entry !== '')
      .map(relativeToRoot)
    entries.push({
      matches: stringList(item.matches),
      excludeMatches: stringList(item.exclude_matches),
      includeGlobs: stringList(item.include_globs),
      excludeGlobs: stringList(item.exclude_globs),
      js,
      runAt,
      world,
      allFrames: item.all_frames === true,
    })
  }
  return entries
}

/**
 * Checks that a manifest `key` decodes to a public key, throwing the refusal the table words.
 * @throws `MANIFEST_UNREADABLE` when the key is not a string or not a DER public key.
 */
function validatedKey(key: unknown): string | undefined {
  if (key === undefined) return undefined
  try {
    if (typeof key !== 'string') throw new TypeError('key is not a string')
    createPublicKey({
      key: Buffer.from(key, 'base64'),
      format: 'der',
      type: 'spki',
    })
    return key
  } catch {
    throw new StudyError(
      'MANIFEST_UNREADABLE',
      'The manifest key is not a valid public key.',
    )
  }
}

/**
 * Reads the messages of an extension's default language, for {@link readShownName}.
 * @param extensionRoot - The extension root's canonical path.
 * @param locale - The manifest's `default_locale`, as it stands there.
 * @returns The messages by name; none for a language or a file that cannot be read.
 * @example await readMessages('/repo/ext', 'en') // => { appName: { message: 'Reading list' } }
 */
async function readMessages(
  extensionRoot: string,
  locale: unknown,
): Promise<Record<string, unknown>> {
  // The locale names a folder, so only the form Chrome knows is read.
  if (typeof locale !== 'string' || !/^\w+$/.test(locale)) return {}
  const messages = await readFile(
    join(extensionRoot, '_locales', locale, 'messages.json'),
    'utf8',
  ).then(parseJsonText, () => undefined)
  return isRecord(messages) ? messages : {}
}

/**
 * Reads the name a translated extension shows, so the learner reads "Reading list" and not `__MSG_appName__`.
 * Called by {@link readExtensionManifest}; like Chrome, it finds a message whatever the case of its name.
 * @param extensionRoot - The extension root's canonical path.
 * @param manifest - The parsed manifest.
 * @param name - Its `name`.
 * @returns The message of the manifest's `default_locale`, or the name as it stands when it points to none.
 * @example
 * await readShownName('/repo/ext', { default_locale: 'en' }, '__MSG_appName__') // => 'Reading list'
 */
async function readShownName(
  extensionRoot: string,
  manifest: Record<string, unknown>,
  name: string,
): Promise<string> {
  const wanted = /^__MSG_([\w@]+)__$/.exec(name)?.[1]?.toLowerCase()
  if (wanted === undefined) return name
  const messages = await readMessages(extensionRoot, manifest.default_locale)
  const entry = Object.entries(messages).find(
    ([key]) => key.toLowerCase() === wanted,
  )?.[1]
  return isRecord(entry) && typeof entry.message === 'string'
    ? entry.message
    : name
}

/**
 * Reads and checks an extension root's manifest.json before a run launches anything, and extracts what the run needs.
 * Called by {@link resolveChromeExtensionRun} after the tree walk; checks that the file reads as JSON, is Manifest V3 and carries a valid `key` when present.
 * @param extensionRoot - The extension root's canonical path.
 * @returns The manifest fields the run uses, with the SHA-256 of the file's bytes.
 * @throws `MANIFEST_UNREADABLE` for a missing, malformed or non-object manifest, one without a name or a version, or an invalid key; `MANIFEST_NOT_V3` for another `manifest_version`.
 * @example
 * await readExtensionManifest('/repo/ext') // => { name: 'My Ext', permissions: ['storage'], popupPath: 'popup/popup.html', workerType: 'classic', … }
 */
export async function readExtensionManifest(
  extensionRoot: string,
): Promise<ExtensionManifest> {
  const manifestBytes = await readFile(
    join(extensionRoot, 'manifest.json'),
  ).catch(() => undefined)
  if (manifestBytes === undefined)
    throw new StudyError('MANIFEST_UNREADABLE', MANIFEST_UNREADABLE_MESSAGE)
  let manifest: unknown
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new StudyError('MANIFEST_UNREADABLE', MANIFEST_UNREADABLE_MESSAGE)
  }
  if (!isRecord(manifest))
    throw new StudyError('MANIFEST_UNREADABLE', MANIFEST_UNREADABLE_MESSAGE)
  // The version is checked before the name, so a version 2 manifest without a name is still MANIFEST_NOT_V3.
  if (manifest.manifest_version !== 3)
    throw new StudyError(
      'MANIFEST_NOT_V3',
      'The extension root needs a Manifest V3 manifest.json.',
      'The extension root needs a Manifest V3 manifest.json. Set "manifest_version": 3 in manifest.json.',
    )
  if (typeof manifest.name !== 'string')
    throw new StudyError('MANIFEST_UNREADABLE', MANIFEST_UNREADABLE_MESSAGE)
  const { version } = manifest
  if (typeof version !== 'string' || version === '')
    throw new StudyError(
      'MANIFEST_UNREADABLE',
      'The manifest.json names no version, and Chrome loads no extension without one.',
      undefined,
      'Give manifest.json a "version". When a build writes the manifest, find where it takes the version from (a field of package.json, a variable of the build script). Recovery: fix, then one new start. Nothing was launched. See codebook://help/chrome-extension#MANIFEST_UNREADABLE.',
    )
  const action = isRecord(manifest.action) ? manifest.action : {}
  const background = isRecord(manifest.background) ? manifest.background : {}
  return {
    name: await readShownName(extensionRoot, manifest, manifest.name),
    version,
    permissions: stringList(manifest.permissions),
    hostPermissions: stringList(manifest.host_permissions),
    optionalPermissions: stringList(manifest.optional_permissions),
    optionalHostPermissions: stringList(manifest.optional_host_permissions),
    contentScripts: parseContentScripts(manifest.content_scripts),
    hasAction: isRecord(manifest.action),
    popupPath: optionalPath(action.default_popup),
    workerPath: optionalPath(background.service_worker),
    workerType: background.type === 'module' ? 'module' : 'classic',
    key: validatedKey(manifest.key),
    sha256: createHash('sha256').update(manifestBytes).digest('hex'),
  }
}
