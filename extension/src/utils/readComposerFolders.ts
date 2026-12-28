import { readFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'

import { z } from 'zod'

import { SCRIPT_COMMAND_LINES_LIMIT } from '../constants'

import { phpTestRefusal } from './phpTestRefusal'

/** The parts of a `composer.json` that say where Composer puts packages, which ones the project asks for and what it calls by its own commands. A part of another shape counts as absent, as an unreadable file does. */
const composerFileSchema = z.object({
  config: z
    .object({
      'vendor-dir': z.string().min(1).optional().catch(undefined),
      'bin-dir': z.string().min(1).optional().catch(undefined),
    })
    .catch({}),
  require: z.record(z.string(), z.unknown()).catch({}),
  'require-dev': z.record(z.string(), z.unknown()).catch({}),
  scripts: z.record(z.string(), z.unknown()).catch({}),
})

/** What a project's `composer.json` says about its packages. */
export type ComposerFolders = {
  /** Where the packages lie, relative to the project's folder: `vendor`. */
  vendor: string
  /** Where their programs lie: `vendor/bin`, or what `bin-dir` names. */
  bin: string
  /** The command lines of the project's `scripts`: those of `test` first, then the others in their own order. A script that others call stands in the place of each call, with what the caller gives it, and by itself. */
  commands: string[]
  /** Whether the project asks for a package, also as one for development alone. */
  asksFor(name: string): boolean
}

/** A line that runs another script of the file, with what it gives that script: `@test:unit --testdox`. Composer keeps the two dashes for itself when its own command runs the script: `@composer run test:unit -- --testdox`. */
const SCRIPT_REFERENCE =
  /^@(?:composer (?:run(?:-script)? )?(\S+)(?: --(?= |$))?|(\S+))(.*)$/s

/**
 * Lists the command lines of all scripts, those of `test` first; a script that another one calls stands in the place of each call, with what that call gives it.
 * @throws `PHP_TEST_SOURCE_REFUSED` (`settings-unreadable`) for scripts that come to more than {@link SCRIPT_COMMAND_LINES_LIMIT} lines.
 */
function commandsOf(scripts: Readonly<Record<string, unknown>>): string[] {
  let count = 0
  const linesOf = (name: string, callers: readonly string[]): string[] => {
    // Composer itself refuses a script that comes to call itself again.
    if (callers.includes(name) || !Object.hasOwn(scripts, name)) return []
    return [scripts[name]].flat().flatMap((line) => {
      if (typeof line !== 'string') return []
      count += 1
      if (count > SCRIPT_COMMAND_LINES_LIMIT)
        throw phpTestRefusal(
          'settings-unreadable',
          `The scripts of composer.json call each other so often that they come to over ${SCRIPT_COMMAND_LINES_LIMIT.toLocaleString('en-US')} command lines. Codebook stops reading there, and without all of them it cannot tell which configuration the test runs with. Let the scripts call each other less often, then start again.`,
          { path: 'composer.json' },
        )
      const [, byComposer, byName = '', given = ''] =
        SCRIPT_REFERENCE.exec(line) ?? []
      const called = byComposer ?? byName
      return Object.hasOwn(scripts, called)
        ? linesOf(called, [...callers, name]).map((own) => own + given)
        : [line]
    })
  }
  const others = Object.keys(scripts).filter((name) => name !== 'test')
  const lines = ['test', ...others].flatMap((name) => linesOf(name, []))
  return [...new Set(lines)]
}

/**
 * Reads where Composer puts a project's packages and their programs (`vendor-dir` and `bin-dir` of its `config`), the commands of its `scripts`, and which packages it asks for.
 *
 * Why it exists: a project that moved these folders starts its tests from there, and Composer's own default is only a default.
 * Called by {@link findPhpProject} for each folder it looks in.
 *
 * @param packageRoot - The real folder that holds `composer.json`; without a readable one, Composer's defaults count.
 * @returns The folders, the command lines, and whether the project asks for a package.
 * @example (await readComposerFolders('/repo')).bin // => 'vendor/bin', or 'bin' with `"config": { "bin-dir": "bin" }`
 */
export async function readComposerFolders(
  packageRoot: string,
): Promise<ComposerFolders> {
  const file = composerFileSchema
    .catch({ config: {}, require: {}, 'require-dev': {}, scripts: {} })
    .parse(
      await readFile(join(packageRoot, 'composer.json'), 'utf8')
        .then((text): unknown => JSON.parse(text))
        .catch(() => undefined),
    )
  const vendor = normalize(file.config['vendor-dir'] ?? 'vendor')
  const bin = file.config['bin-dir'] ?? '{$vendor-dir}/bin'
  return {
    vendor,
    bin: normalize(bin.replaceAll('{$vendor-dir}', vendor)),
    commands: commandsOf(file.scripts),
    asksFor: (name) => name in file.require || name in file['require-dev'],
  }
}
