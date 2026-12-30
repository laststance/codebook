import {
  SECRET_FRAME_VALUE_COPY_MIN_CHARS,
  VITE_MASKED_VALUE_MIN_CHARS,
  VITE_MODE_ENV_NAMES,
} from '../constants'

import { isSecretName } from './isSecretName'
import { loadExpoEnvFiles } from './loadExpoEnvFiles'
import { parseExpoEnvText } from './parseExpoEnvText'
import {
  REACT_SCRIPTS_ENV_FILE_POLICY,
  readReactScriptsEnvFile,
} from './readReactScriptsEnvFile'

/** Lists the env files of a mode, highest priority first. @example envFilesOfMode('development') // => ['.env.development.local', '.env.local', '.env.development', '.env'] */
function envFilesOfMode(mode: string): string[] {
  return [`.env.${mode}.local`, '.env.local', `.env.${mode}`, '.env']
}

/**
 * Reads the values of the `.env` files the server code of a run may load by itself, so the run can hide them: the app's own API (`apiServer`), or the code the Vite dev server runs in a run with a server stop.
 *
 * Why it exists: server code prints and holds what it reads from its package's `.env` (and the repository root's files), and those values are in neither the learner's secrets nor what the app's launcher loaded. Called by {@link ConfiguredBrowserRun} before the API launches and by {@link launchViteDevelopmentServer} before Vite does, with the same file set and loader the Expo app launch masks with ({@link loadExpoEnvFiles}).
 * Each file is read on its own (raw, unexpanded values included) and the folder's expanded values are added when they settle, so one oversized, irregular or over-expanding file skips only itself, never the readable files beside it. The server's own reading of a skipped file is not Codebook's to refuse here. A variable that only names the mode ({@link VITE_MODE_ENV_NAMES}) is no secret and is left out.
 * @param roots - Folders to read the files of (the package root of the API or the app, and the repository root); duplicates read once.
 * @param mode - The mode the run's script names (`--mode staging`), whose files are read beside those of development.
 * @returns The distinct values at least {@link VITE_MASKED_VALUE_MIN_CHARS} characters long, so a short word is not blanked everywhere; of a variable whose name says that it is a credential, from {@link SECRET_FRAME_VALUE_COPY_MIN_CHARS} on.
 * @example await collectApiEnvFileValues(['/repo/server', '/repo']) // => ['s3cr3t-db-pass'] for server/.env: DB_PASSWORD=s3cr3t-db-pass
 */
export async function collectApiEnvFileValues(
  roots: readonly string[],
  mode = 'development',
): Promise<string[]> {
  const values = new Set<string>()
  for (const root of new Set(roots))
    for (const readMode of new Set(['development', mode]))
      await addFolderValues(values, root, envFilesOfMode(readMode))
  return [...values]
}

/**
 * Adds the values of one folder's env files: those of each file as written, then those of the whole folder with their references expanded.
 * Called by {@link collectApiEnvFileValues} for each folder and mode.
 * @param target - The set collecting values.
 * @param root - The folder.
 * @param names - Its files, highest priority first.
 * @example await addFolderValues(values, '/repo', ['.env.local', '.env'])
 */
async function addFolderValues(
  target: Set<string>,
  root: string,
  names: readonly string[],
): Promise<void> {
  // Raw values per file: one failing file skips only itself.
  for (const name of names) {
    try {
      const text = await readReactScriptsEnvFile(
        root,
        name,
        REACT_SCRIPTS_ENV_FILE_POLICY,
      )
      if (text !== undefined) addLongValues(target, parseExpoEnvText(text))
    } catch {
      // A file Codebook cannot settle contributes no value.
    }
  }
  const environment = new Map<string, string>()
  try {
    await loadExpoEnvFiles(
      root,
      environment,
      REACT_SCRIPTS_ENV_FILE_POLICY,
      names,
    )
  } catch {
    // An over-expanding folder adds nothing beyond its raw values.
    return
  }
  addLongValues(target, environment)
}

/** Whether a variable's name says that its value lets somebody in: a password, a token, a key or a PIN. @example isCredential('DB_PASSWORD') // => true */
function isCredential(name: string): boolean {
  return isSecretName(name) || /(?:^|_)PIN$/i.test(name)
}

/**
 * Adds the values long enough to mask to the set, without those that only name the mode. A credential is hidden when it is short, too.
 *
 * Called by {@link addFolderValues} for raw and expanded values alike.
 * @param target - The set collecting values.
 * @param found - Candidate variables, name and value.
 * @example addLongValues(new Set(), new Map([['DB_PASSWORD', 's3cr3t-db-pass']]))
 */
function addLongValues(
  target: Set<string>,
  found: Iterable<[string, string]>,
): void {
  for (const [name, value] of found) {
    const shortest = isCredential(name)
      ? SECRET_FRAME_VALUE_COPY_MIN_CHARS
      : VITE_MASKED_VALUE_MIN_CHARS
    if (value.length >= shortest && !VITE_MODE_ENV_NAMES.includes(name))
      target.add(value)
  }
}
