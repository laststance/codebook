import { access, readFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

import {
  NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS,
  type LibraryPackageManagerName,
} from '../constants'

import { isProgramFile } from './isProgramFile'
import { isYarnBerryProject } from './readDeclaredDevelopmentPort'

/** The most characters of a declared `packageManager` text that status and error details quote. */
const PACKAGE_MANAGER_TEXT_LIMIT_CHARS = 200

/**
 * Makes a declared `packageManager` text safe to quote: control characters removed, then cut to {@link PACKAGE_MANAGER_TEXT_LIMIT_CHARS}.
 * Used by the manager decision and by `codebook_status`, because the field is the repository's own text.
 * @param text - The raw field text, a lockfile list or a manager name.
 * @returns The text without control characters, at most 200 characters.
 * @example
 * boundedPackageManagerText('pnpm\u001b[0m') // => 'pnpm[0m'
 */
export function boundedPackageManagerText(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .slice(0, PACKAGE_MANAGER_TEXT_LIMIT_CHARS)
}

/** The reasons {@link resolveRepositoryPackageManager} gives for a repository it cannot build with. */
type PackageManagerRefusalReason =
  | 'package-manager-unsupported'
  | 'package-manager-unknown'
  | 'package-manager-missing'

/** The answer of {@link resolveRepositoryPackageManager}. */
export type RepositoryPackageManagerResult =
  | {
      ok: true
      name: LibraryPackageManagerName
      /** The version the root `packageManager` field declares; `null` without the field. */
      version: string | null
      /** The absolute path of the program found on the searched `PATH`. */
      executable: string
      /** Whether its `pack` always runs the package's own `prepack`: Yarn 2 and later, whose `pack` also has other options than Yarn 1's. */
      packsWithScripts: boolean
    }
  | {
      ok: false
      reason: PackageManagerRefusalReason
      /** The declared `packageManager` text, the lockfile names found, or the manager name that was not found; for `details.packageManager`. */
      packageManager: string
    }

/** What {@link resolveRepositoryPackageManager} looks with; each is the real one unless a test names its own. */
type PackageManagerLookupInputs = {
  /** The text of the `PATH` the build will run with (the external Node's folder first). */
  pathText: string
  /** The system whose program names apply. */
  platform?: NodeJS.Platform
  /** Says whether a path is a program this user may start. */
  isProgramFile?: (path: string) => Promise<boolean>
}

/** The manager decision before the program is looked up. */
type ManagerDecision =
  | { ok: true; name: LibraryPackageManagerName; version: string | null }
  | { ok: false; reason: PackageManagerRefusalReason; packageManager: string }

/** The files that decide the manager when the root declares none, with the manager each belongs to. */
const MANAGER_FILES: ReadonlyArray<
  readonly [string, LibraryPackageManagerName]
> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['pnpm-workspace.yaml', 'pnpm'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['yarn.lock', 'yarn'],
  ['.yarnrc.yml', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
]

/** The shape of a `packageManager` field: a name, `@`, a version, and an optional `+hash`. */
const PACKAGE_MANAGER_FIELD = /^([a-z][a-z0-9-]*)@(\d[0-9A-Za-z.-]*)(?:\+.+)?$/

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  )
}

/** Reads the root `packageManager` field: `undefined` when the file or the field is absent, otherwise the raw value (which may not be text). */
async function readDeclaredField(repositoryRoot: string): Promise<unknown> {
  try {
    const manifest: unknown = JSON.parse(
      await readFile(join(repositoryRoot, 'package.json'), 'utf8'),
    )
    return typeof manifest === 'object' && manifest !== null
      ? Reflect.get(manifest, 'packageManager')
      : undefined
  } catch {
    return undefined
  }
}

/** Judges a declared `packageManager` value. */
function judgeDeclared(declared: unknown): ManagerDecision {
  // A value that is not text (JSON allows an object) is unsupported; it is never converted to text, which can throw.
  if (typeof declared !== 'string')
    return {
      ok: false,
      reason: 'package-manager-unsupported',
      packageManager: declared === null ? 'null' : typeof declared,
    }
  const match = PACKAGE_MANAGER_FIELD.exec(declared)
  // A malformed value cannot be trusted to name the manager.
  if (match === null)
    return {
      ok: false,
      reason: 'package-manager-unsupported',
      packageManager: boundedPackageManagerText(declared),
    }
  const [, declaredName, version] = match
  const name = NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS.find(
    (known) => known === declaredName,
  )
  if (name !== undefined) return { ok: true, name, version: version ?? null }
  return {
    ok: false,
    reason: 'package-manager-unsupported',
    packageManager: boundedPackageManagerText(declared),
  }
}

/** Decides the manager from the declared field or, without one, from the files that a manager leaves at the root. */
async function decideManager(repositoryRoot: string): Promise<ManagerDecision> {
  const declared = await readDeclaredField(repositoryRoot)
  if (declared !== undefined) return judgeDeclared(declared)
  const found = new Map<LibraryPackageManagerName, string>()
  for (const [file, name] of MANAGER_FILES)
    if (!found.has(name) && (await exists(join(repositoryRoot, file))))
      found.set(name, file)
  // The files of two managers cannot decide.
  if (found.size > 1)
    return {
      ok: false,
      reason: 'package-manager-unknown',
      packageManager: [...found.values()].join(', '),
    }
  // A repository that names none, as a library that keeps no lockfile, is npm's: Node brings it.
  const [name = 'npm'] = found.keys()
  return { ok: true, name, version: null }
}

/** Finds a program by name in the absolute folders of `PATH`, in order. */
async function findOnPath(
  programName: string,
  inputs: PackageManagerLookupInputs,
): Promise<string | undefined> {
  const platform = inputs.platform ?? process.platform
  const isProgram = inputs.isProgramFile ?? isProgramFile
  const names =
    platform === 'win32'
      ? [`${programName}.exe`, `${programName}.com`]
      : [programName]
  const folders = inputs.pathText
    .split(platform === 'win32' ? ';' : delimiter)
    // An empty or relative entry means the current folder, which is the learner's project and is never searched.
    .filter((folder) => folder !== '' && isAbsolute(folder))
  for (const folder of folders)
    for (const name of names) {
      const candidate = join(folder, name)
      if (await isProgram(candidate)) return candidate
    }
  return undefined
}

/**
 * Decides which package manager builds a repository's library and finds it on the run's `PATH`.
 *
 * The root `package.json` `packageManager` field wins; a malformed value or another manager than {@link NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS} is unsupported. Without the field the lockfile or the manager's own settings file decides: those of two managers are unknown, and none means npm.
 * Called by {@link prepareLibraryPackage} before the library route starts anything, and by `codebook_status` for the `node-script` prerequisite.
 * @param repositoryRoot - The opened repository's root.
 * @param inputs - The `PATH` the build runs with and, for tests, the platform and program check.
 * @returns
 * - `{ ok: true, name, version, executable, packsWithScripts }` for a manager found on `PATH`; `version` is `null` when no field declares it
 * - `{ ok: false, reason, packageManager }` with `package-manager-unsupported`, `package-manager-unknown` or `package-manager-missing`
 * @example
 * await resolveRepositoryPackageManager('/repo', { pathText: '/node/bin:/usr/bin' }) // => { ok: true, name: 'pnpm', version: '11.23.0', executable: '/usr/bin/pnpm', packsWithScripts: false }
 */
export async function resolveRepositoryPackageManager(
  repositoryRoot: string,
  inputs: PackageManagerLookupInputs,
): Promise<RepositoryPackageManagerResult> {
  const decision = await decideManager(repositoryRoot)
  if (!decision.ok) return decision
  const executable = await findOnPath(decision.name, inputs)
  if (executable === undefined)
    return {
      ok: false,
      reason: 'package-manager-missing',
      packageManager: decision.name,
    }
  const { name, version } = decision
  return {
    ...decision,
    executable,
    packsWithScripts:
      name === 'yarn' &&
      (await isYarnBerryProject(
        [repositoryRoot],
        version === null ? undefined : `yarn@${version}`,
      )),
  }
}
