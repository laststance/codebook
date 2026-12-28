import type { StudyError } from '../errors'

import { laravelRefusal } from './laravelRefusal'
import { unreadableSettingsSentence } from './phpTestRefusal'

/**
 * Builds the refusal of a Laravel application for an `.env` file whose secrets Codebook would have to hide and cannot read.
 * Called by {@link planLaravelRun} and {@link readLaravelEnvFile} at a start, and by {@link readLaravelApplication}, whose status says the same beforehand.
 * @param file - The file as the sentence names it.
 * @param why - What is the matter with it, as the end of a sentence.
 * @returns `LARAVEL_REFUSED` with `settings-unreadable`.
 * @example unreadableLaravelSettings('.env', 'it could not be opened').details // => { reason: 'settings-unreadable', sideEffects: 'none', path: '.env' }
 */
export function unreadableLaravelSettings(
  file: string,
  why: string,
): StudyError {
  return laravelRefusal(
    'settings-unreadable',
    unreadableSettingsSentence(file, why, 'application'),
    { path: file },
  )
}
