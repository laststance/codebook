import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import { z } from 'zod'

import {
  NEXT_SETTINGS_OUTPUT_LIMIT_BYTES,
  NEXT_SETTINGS_TIMEOUT_MS,
} from '../constants'

import { buildDevelopmentServerEnvironment } from './developmentServerEnvironment'
import type { NextBundler } from './devScriptBundlerOf'
import { withNodeFirst } from './pathWithNodeFirst'
import type { ResolvedNextPackage } from './resolveNextPackage'

/** What one Next project's own configuration says about how its development server is started, built and served. */
export type NextSettings = {
  /** The folder the development server writes its build to, relative to the package root with `/` separators; not below it when the project's `distDir` leads elsewhere. */
  buildFolder: string
  /** The project's `pageExtensions`, in Next's order. */
  pageExtensions: string[]
  /** The path every page is served below; absent when the project sets none. */
  basePath?: string
  /** Whether the project sets `i18n` routing. */
  hasI18n: boolean
  /** The bundler Next would build with once it read the configuration: a plugin such as `withRspack` changes it there, by the variables Next reads. */
  bundler: 'Turbopack' | 'webpack' | 'Rspack'
}

/** The fields {@link SETTINGS_SCRIPT} prints. */
const printedSettingsSchema = z.object({
  distDir: z.string().min(1),
  pageExtensions: z.array(z.string().min(1)).min(1),
  basePath: z.string(),
  hasI18n: z.boolean(),
  bundler: z.enum(['Turbopack', 'webpack', 'Rspack']),
})

/**
 * The program that asks the project's own Next for its configuration, as `next dev` does before it starts: the `.env` files, `next.config` in any of its forms, a function or a plugin's wrapper around it, and Next's defaults for the installed version.
 * It prints one line that starts with the mark it was given, so what the configuration itself prints is never taken for the answer, and ends at once, so a watcher the configuration started does not stay.
 */
const SETTINGS_SCRIPT = [
  'const [mark, configModule, packageRoot] = process.argv.slice(1);',
  "process.env.NODE_ENV = process.env.NODE_ENV || 'development';",
  'require(configModule)',
  "  .default('phase-development-server', packageRoot, { silent: true })",
  '  .then((config) => {',
  '    const settings = { distDir: config.distDir, pageExtensions: config.pageExtensions, basePath: config.basePath || "", hasI18n: Boolean(config.i18n), bundler: process.env.TURBOPACK ? "Turbopack" : process.env.NEXT_RSPACK ? "Rspack" : "webpack" };',
  "    process.stdout.write('\\n' + mark + JSON.stringify(settings) + '\\n', () => process.exit(0));",
  '  }, () => process.exit(1));',
].join('\n')

/**
 * Loads a Next project's configuration with the project's own Next, in a process of its own, before the development server starts.
 *
 * Why it exists: where the build goes, which files are pages and whether Codebook can serve the project follow from the installed version and from code in `next.config`, so reading the file as text or knowing one version's folder is wrong for other projects. Next's loader (`next/dist/server/config`) is what `next dev` itself calls. Called by {@link settleNextPackage} once per start; `codebook_status` never calls it, because it runs the project's code.
 * @param nextPackage - The app and the Next it resolved.
 * @param node - The Node the run uses.
 * @param signal - Ends the load with the run.
 * @param bundler - The bundler Next is started with: a `next.config` may choose its `distDir`, or another bundler, from the variable `TURBOPACK` that `next dev` sets for it.
 * @returns The settings; `undefined` when Next has no such loader, the configuration throws or the load passes {@link NEXT_SETTINGS_TIMEOUT_MS}: the start goes on with Next's defaults, and Next words its own failure.
 * @throws The abort reason when `signal` aborts.
 * @example
 * await readNextSettings(nextPackage, '/usr/bin/node', signal, { bundler: 'turbopack', reason: '…' })
 * // => { buildFolder: '.next/dev', pageExtensions: ['tsx', 'ts', 'jsx', 'js'], hasI18n: false, bundler: 'Turbopack' }
 */
export async function readNextSettings(
  nextPackage: Pick<ResolvedNextPackage, 'nextFolder' | 'packageRoot'>,
  node: string,
  signal: AbortSignal,
  { bundler, option }: Pick<NextBundler, 'bundler' | 'option'>,
): Promise<NextSettings | undefined> {
  const { nextFolder, packageRoot } = nextPackage
  const configModule = join(nextFolder, 'dist/server/config.js')
  const mark = `${randomUUID()} `
  try {
    await access(configModule)
    const load = promisify(execFile)(
      node,
      ['-e', SETTINGS_SCRIPT, mark, configModule, packageRoot],
      {
        cwd: packageRoot,
        env: {
          ...withNodeFirst(buildDevelopmentServerEnvironment(), node),
          // As `next dev` sets it: `1` for its own option, `auto` where it chose Turbopack by itself.
          ...(bundler === 'turbopack' && { TURBOPACK: option ? '1' : 'auto' }),
        },
        signal,
        timeout: NEXT_SETTINGS_TIMEOUT_MS,
        maxBuffer: NEXT_SETTINGS_OUTPUT_LIMIT_BYTES,
        killSignal: 'SIGKILL',
        windowsHide: true,
      },
    )
    // A configuration that asks a question on the terminal gets an end of input instead of waiting for the time limit.
    load.child.stdin?.end()
    const { stdout } = await load
    const answer = stdout.split('\n').find((line) => line.startsWith(mark))
    if (answer === undefined) return undefined
    const printed = printedSettingsSchema.parse(
      JSON.parse(answer.slice(mark.length)),
    )
    return {
      buildFolder: relative(packageRoot, resolve(packageRoot, printed.distDir))
        .split(sep)
        .join('/'),
      pageExtensions: printed.pageExtensions,
      ...(printed.basePath === '' ? {} : { basePath: printed.basePath }),
      hasI18n: printed.hasI18n,
      bundler: printed.bundler,
    }
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}
