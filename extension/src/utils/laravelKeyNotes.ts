import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { readLaravelEnvFile } from './readLaravelEnvFile'

/** The setting that Laravel encrypts its cookies with. */
const KEY_SETTING = 'APP_KEY'

/** How the configuration takes the key from that setting alone; one with another value beside it needs none. */
const KEY_FROM_SETTING = /\benv\(\s*(['"])APP_KEY\1\s*,?\s*\)/

/** Tells whether the application has its key from the setting alone. A new Laravel can do without the file, and then the framework's own says the same. */
async function readsKeySetting(packageRoot: string): Promise<boolean> {
  const configuration = await readFile(
    join(packageRoot, 'config/app.php'),
    'utf8',
  ).catch(() => undefined)
  return configuration === undefined || KEY_FROM_SETTING.test(configuration)
}

/** Tells whether an application has no key. Called by {@link laravelKeyNotes}. */
async function lacksKey(
  packageRoot: string,
  declared: Readonly<Record<string, string>>,
): Promise<boolean> {
  if (declared[KEY_SETTING]) return false
  const settings = await readLaravelEnvFile(packageRoot, declared.APP_ENV)
  return (
    !settings.get(KEY_SETTING)?.trim() && (await readsKeySetting(packageRoot))
  )
}

/**
 * Says of an application without a key which of its pages fail, and what the learner does.
 *
 * Why it exists: `cp .env.example .env` leaves the key empty, and a learner should not learn it from an error page. It refuses nothing: Laravel needs the key for the session and the cookies of its `web` middleware group, and a page of `routes/api.php`, or one that stands in the web root, runs without it. A page that does fail for it is answered with the same command by {@link laravelEntryRefusal}.
 * Called by {@link planLaravelRun} for the notes of a run and by {@link readLaravelApplication} for the status.
 * @param packageRoot - The application's folder.
 * @param declared - `phpServer.env` of the declaration, which wins over the file.
 * @returns The one sentence; nothing for an application with a key, or with one that its configuration takes from elsewhere.
 * @throws `LARAVEL_REFUSED` with `settings-unreadable` for an `.env` file that cannot be read.
 * @example (await laravelKeyNotes('/repo', {})).length // => 1 while `.env` reads `APP_KEY=`
 */
export async function laravelKeyNotes(
  packageRoot: string,
  declared: Readonly<Record<string, string>>,
): Promise<string[]> {
  return (await lacksKey(packageRoot, declared))
    ? [
        `\`${KEY_SETTING}\` is empty. Laravel answers every page that has a session, as those of \`routes/web.php\` have, with an error then: for such a page the learner first runs \`php artisan key:generate\` in the folder of the application. Other pages run without it.`,
      ]
    : []
}
