import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

/** The fields a package manager hands to a script with all they hold; of the others only a plain value is handed over. */
const NESTED_FIELDS: ReadonlySet<string> = new Set(['config', 'engines', 'bin'])

const packageSchema = z.record(z.string(), z.unknown())

const scriptsSchema = z.record(z.string(), z.string()).catch({})

/** The scripts of a project folder and what a package manager tells each of them about the package. */
type ScriptPackage = {
  /** The scripts by name; empty when the folder has no readable package.json or it declares none. */
  scripts: Readonly<Record<string, string>>
  /** The environment variables `npm_package_json`, `npm_package_name`, `npm_package_version` and the like. */
  variables: Readonly<Record<string, string>>
}

/** Names a field and all it holds the way npm does: `config.port` is `npm_package_config_port`. */
function variablesOfField(name: string, value: unknown): [string, string][] {
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).flatMap(([key, inner]) =>
      variablesOfField(`${name}_${key}`, inner),
    )
  // npm hands over an empty text for a value that says no.
  return [[name, value === null || value === false ? '' : String(value)]]
}

/**
 * Reads what a project folder's package.json gives to one of its scripts: the scripts themselves, and the variables npm, pnpm, Yarn and Bun set for them.
 *
 * Why it exists: a build script or a config often reads `process.env.npm_package_version`, which only a package manager sets, and Codebook runs the script without one. Called by {@link buildProjectExtension} before anything starts, to refuse a script the project does not have, and by {@link buildWxtExtension} for the config that WXT loads.
 * @param projectRoot - The folder that holds the package.json.
 * @returns The scripts and the variables; both empty when the folder has no readable package.json.
 * @example await readScriptPackage('/repo/ext') // => { scripts: { build: 'vite build' }, variables: { npm_package_json: '/repo/ext/package.json', npm_package_name: 'clip', npm_package_version: '1.4.0' } }
 */
export async function readScriptPackage(
  projectRoot: string,
): Promise<ScriptPackage> {
  const file = join(projectRoot, 'package.json')
  const manifest = await readFile(file, 'utf8')
    .then((text) => packageSchema.parse(JSON.parse(text)))
    .catch(() => undefined)
  if (manifest === undefined) return { scripts: {}, variables: {} }
  return {
    scripts: scriptsSchema.parse(manifest.scripts),
    variables: Object.fromEntries([
      ['npm_package_json', file],
      ...Object.entries(manifest)
        .filter(
          ([name, value]) =>
            NESTED_FIELDS.has(name) || typeof value !== 'object',
        )
        .flatMap(([name, value]) =>
          variablesOfField(`npm_package_${name}`, value),
        ),
    ]),
  }
}
