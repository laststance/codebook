import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

import type { StudyError } from '../errors'

import { loadExpoEnvFiles } from './loadExpoEnvFiles'
import { parseExpoEnvText } from './parseExpoEnvText'
import { phpArrayFileValues } from './phpArrayFileValues'
import {
  type EnvFileReadPolicy,
  readReactScriptsEnvFile,
} from './readReactScriptsEnvFile'

/** A value with the name it was given; the name tells whether it can be a secret. */
export type NamedValue = { name: string; value: string }

/** An `.env` file by its name. Laravel and Symfony put the name of the environment behind it, which a project chooses: `.env.testing`, `.env.ci`. */
const ENV_FILE = /^\.env(?:\..+)?$/i
/** One that is PHP: `.env.local.php`, which `composer dump-env` writes. */
const PHP_ENV_FILE = /\.php$/i
/** The name of the environment in that of a file. */
const ENVIRONMENT_OF_FILE = /^\.env\.(.+?)(?:\.local)?$/i

/** One line that sets a variable; the value goes on to the line's end, whatever the parser makes of a quote or a `#` in it. The name is whatever stands before the sign: which names a parser takes is its own matter, and a value under one that it refuses is hidden as well. */
const ENV_LINE =
  /^[ \t]*(?:export[ \t]+)?([^\s=#](?:[^=\r\n]*[^\s=])?)[ \t]*=[ \t]*(.*?)[ \t]*$/gm
/** A name in quotes, which phpdotenv takes: `"DB_PASSWORD"=…`, `export 'DB_PASSWORD'=…`. */
const QUOTED_NAME =
  /^([ \t]*(?:export[ \t]+)?)(["'])([^"'=\r\n]+)\2(?=[ \t]*=)/gm

/** What an escape in double quotes stands for; every other escaped character is itself. */
const ESCAPED: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
  f: '\f',
  v: '\v',
}

/**
 * Lists what a line's value can become. phpdotenv, Symfony's Dotenv and dotenv agree on plain values only: `pa#ss` ends at the `#` for one and not for the other, and one takes `\"` for a quote that the other keeps.
 * @example formsOfLine('"a\\"b" # note') // => ['"a\\"b" # note', 'a\\"b', 'a"b']
 */
function formsOfLine(rest: string): string[] {
  const quoted = /^(["'])(.*)\1(?:[ \t]+#.*)?$/.exec(rest)?.[2]
  const unquoted = quoted ?? rest.replace(/[ \t]+#.*$/, '')
  return [
    rest,
    unquoted,
    unquoted.replace(
      /\\(.)/gs,
      (_whole, letter: string) => ESCAPED[letter] ?? letter,
    ),
  ]
}

/** Lists the `.env` files of a folder. A folder of that name, such as an environment of Python, is none, as for both frameworks. Called by {@link readPhpEnvFileValues}. */
async function envFilesOf(
  folder: string,
  { refusal }: EnvFileReadPolicy,
): Promise<string[]> {
  const names = await readdir(folder).catch(() => {
    throw refusal('.env', 'its folder could not be listed')
  })
  const files: string[] = []
  for (const name of names.filter((entry) => ENV_FILE.test(entry))) {
    const entry = await stat(join(folder, name)).catch(() => undefined)
    if (!entry?.isDirectory()) files.push(name)
  }
  return files
}

/** Lists the files that are there in the groups a framework merges, the one that wins first: Symfony reads up to four for each environment, Laravel one alone. Called by {@link readPhpEnvFileValues}. @example mergedFilesOf(['.env', '.env.ci']) // => [['.env'], ['.env.ci', '.env'], ['.env'], ['.env.ci']] */
function mergedFilesOf(files: readonly string[]): string[][] {
  const environments = new Set(
    files.flatMap((name) => ENVIRONMENT_OF_FILE.exec(name)?.[1] ?? []),
  )
  const merged = ['', ...environments].map((name) => [
    ...(name ? [`.env.${name}.local`, `.env.${name}`] : []),
    '.env.local',
    '.env',
  ])
  return [
    ...merged.map((names) => names.filter((name) => files.includes(name))),
    ...files.map((name) => [name]),
  ]
}

/** Takes the quotes off the names, which the shared readers do not know. Called by {@link readPhpEnvFileValues}. @example withPlainNames('export "DB_KEY"=a') // => 'export DB_KEY=a' */
const withPlainNames = (text: string): string =>
  text.replace(QUOTED_NAME, '$1$3')

/** Reads the values of one file as each reader of such files takes them. Called by {@link readPhpEnvFileValues}. */
function valuesOfText(text: string): Array<[name: string, value: string]> {
  return [
    ...parseExpoEnvText(text),
    ...Array.from(text.matchAll(ENV_LINE), ([, name = '', rest = '']) =>
      formsOfLine(rest).map((value): [string, string] => [name, value]),
    ).flat(),
  ]
}

/**
 * Reads every value that the `.env` files of a folder can give a PHP test: as it is written, as each reader of such files takes it, and with its references to other values resolved.
 *
 * Why it exists: a value that Codebook reads otherwise than the program would be shown. So the forms are collected, and a file that cannot be read refuses the run instead of leaving a hole. Which file a test loads is decided by a name (`APP_ENV`) that the program can set anywhere, so every `.env` file of the folder is read.
 * Called by {@link readPhpSettingsFiles} for the folder the program starts in and each one above it, up to the repository's root.
 *
 * @param folder - The folder.
 * @param refusal - Words the refusal of a file that is there and cannot be read, is too large, or whose references do not end, and of a PHP file that is no plain array.
 * @returns The values with their names; one name can have several.
 * @throws What `refusal` builds.
 * @example await readPhpEnvFileValues('/repo', refusal) // => [{ name: 'DB_PASSWORD', value: 'hunter2-long' }, …]
 */
export async function readPhpEnvFileValues(
  folder: string,
  refusal: (name: string, why: string) => StudyError,
): Promise<NamedValue[]> {
  const policy: EnvFileReadPolicy = { refuseUnreadable: true, refusal }
  const values: NamedValue[] = []
  const add = (found: Iterable<[string, string]>): void => {
    for (const [name, value] of found) values.push({ name, value })
  }
  const files = await envFilesOf(folder, policy)
  for (const file of files) {
    const text = await readReactScriptsEnvFile(folder, file, policy)
    if (text === undefined) continue
    const found = PHP_ENV_FILE.test(file)
      ? phpArrayFileValues(text)
      : valuesOfText(withPlainNames(text))
    if (!found)
      throw refusal(
        file,
        'it is not the plain array that `composer dump-env` writes',
      )
    add(found)
  }
  const textFiles = files.filter((file) => !PHP_ENV_FILE.test(file))
  for (const names of mergedFilesOf(textFiles)) {
    const resolved = new Map<string, string>()
    await loadExpoEnvFiles(folder, resolved, policy, names, withPlainNames)
    add(resolved)
  }
  return values
}
