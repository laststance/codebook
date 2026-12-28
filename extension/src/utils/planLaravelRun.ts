import { realpath } from 'node:fs/promises'

import type { LaravelPlan } from '../laravelRunTypes'
import { compiledViewFolders } from '../livewireClassCopies'
import type { ReadPhpCodeLines } from '../phpDebugTypes'
import type { PhpRunSecrets } from '../phpRunSecrets'
import type { LaravelConfiguration } from '../repositoryConfigSchemas'

import {
  assertOneStopPerLine,
  checkDeclaredSourceFile,
} from './checkDeclaredSourceFile'
import { checkPhpStopLines } from './checkPhpStopLines'
import { chooseLaravelScripts } from './chooseLaravelScripts'
import { type DeclaredPhpStop, declaredPhpStopsOf } from './declaredPhpStopsOf'
import { findCachedLaravelConfig } from './findCachedLaravelConfig'
import { laravelKeyNotes } from './laravelKeyNotes'
import { laravelRefusal } from './laravelRefusal'
import { missingPhpPrerequisite } from './missingPhpPrerequisite'
import { phpNeededByComposer } from './phpNeededByComposer'
import type { CheckedRustStop } from './planRustTestExecution'
import {
  type LaravelApplicationGap,
  readLaravelApplicationFiles,
} from './readLaravelApplicationFiles'
import type { NamedValue } from './readPhpEnvFileValues'
import {
  LARAVEL_PAGE_PURPOSE,
  LARAVEL_STOP_PURPOSE,
  readPhpInstallation,
  readPlainPhp,
} from './readPhpInstallation'
import type { ResolvedPackage } from './resolveNextPackage'
import { resolveRustDeclaredStops } from './rustCargoShared'
import { unreadableLaravelSettings } from './unreadableLaravelSettings'
import { assertAgreedPhp } from './verifyPhpForLaunch'

/** What {@link planLaravelRun} checks with. */
export type LaravelPlanInput = {
  /** The opened repository's root. */
  workspace: string
  /** The folder that holds `artisan` ({@link resolveLaravelPackage}). */
  package: ResolvedPackage
  /** The declaration; none for the server of a saved session, which pauses nowhere. */
  configuration?: LaravelConfiguration
  /** The environment PHP is asked in ({@link buildPhpEnvironment}). */
  environment: Readonly<Record<string, string>>
  /** Learns every secret of the project's settings files. */
  secrets: PhpRunSecrets
  readCodeLines: ReadPhpCodeLines
  /** The run's Node, which starts the project's Vite. */
  node: string
  /** Where each citation of the article ends, by the stops' `anchorIndex`; none for a run without stops. */
  citations?: readonly { endLine: number }[]
  signal: AbortSignal
}

/** An application's folder as the checks read it and as their sentences name it. */
type ApplicationFolder = { packageRoot: string; named: string }

/** The refusal of a folder that lacks something no run can start without. */
const GAP_REFUSALS: Record<
  LaravelApplicationGap,
  {
    reason: Parameters<typeof laravelRefusal>[0]
    sentence: (named: string) => string
  }
> = {
  artisan: {
    reason: 'not-laravel',
    sentence: (named) =>
      `"${named}" has no \`artisan\` file, so it is no Laravel application. Declare the folder that holds it as packageRoot.`,
  },
  packages: {
    reason: 'dependencies-missing',
    sentence: (named) =>
      `"${named}" has no \`vendor/autoload.php\`. Run \`composer install\` in that folder, then start again.`,
  },
  'web-root': {
    reason: 'web-root',
    sentence: (named) =>
      `"${named}" has no \`public/index.php\`. This version of Codebook serves Laravel's own web root only.`,
  },
  settings: {
    reason: 'env-missing',
    sentence: (named) =>
      `"${named}" has no \`.env\` file. Set the application up as its README says (\`cp .env.example .env\`, \`php artisan key:generate\`, its database), then start again.`,
  },
  framework: {
    reason: 'dependencies-missing',
    sentence: (named) =>
      `"${named}" has no installed Laravel framework below \`vendor/\`. Run \`composer install\` in that folder, then start again.`,
  },
  'server-script': {
    reason: 'dependencies-missing',
    sentence: (named) =>
      `"${named}" has no \`server.php\` for PHP's web server, neither of its own nor in the framework. Run \`composer install\` in that folder, then start again.`,
  },
}

/** Refuses a folder that is no installed Laravel application, by the first thing it lacks. Called by {@link planLaravelRun} first. */
async function checkApplication({
  packageRoot,
  named,
}: ApplicationFolder): Promise<
  Pick<LaravelPlan, 'laravelVersion' | 'serverScript'>
> {
  const {
    gaps: [gap],
    laravelVersion,
    serverScript,
  } = await readLaravelApplicationFiles(packageRoot)
  const isFound = laravelVersion !== undefined && serverScript !== undefined
  if (gap === undefined && isFound) return { laravelVersion, serverScript }
  // What was not found is named as a gap; the default only tells the compiler so.
  const { reason, sentence } = GAP_REFUSALS[gap ?? 'framework']
  throw laravelRefusal(reason, sentence(named), { packageRoot: named })
}

/** Finds the PHP of the run: with its Xdebug when a stop lies in PHP, else alone. */
async function findPhp(
  { environment, signal }: LaravelPlanInput,
  packageRoot: string,
  hasPhpStop: boolean,
): Promise<LaravelPlan['php']> {
  const php = hasPhpStop
    ? await readPhpInstallation(environment, packageRoot, signal, {
        purpose: LARAVEL_STOP_PURPOSE,
      })
    : await readPlainPhp(environment, packageRoot, signal, {
        purpose: LARAVEL_PAGE_PURPOSE,
      })
  if ('missing' in php) throw missingPhpPrerequisite(php.missing)
  const needed = await phpNeededByComposer(packageRoot, php.version)
  if (needed !== undefined)
    throw missingPhpPrerequisite(
      `The installed packages of this application need PHP ${needed} or later, and \`php\` in its folder is PHP ${php.version} (${php.php}). Make a newer PHP the first one on PATH there, or install the packages for this one (\`composer install\`).`,
    )
  return php
}

/** Refuses an application that does not read its `.env` file: the question would name another database than the one in use, and its password is none that Codebook knows. */
async function refuseCachedConfiguration(
  { packageRoot, named }: ApplicationFolder,
  settings: readonly NamedValue[],
): Promise<void> {
  const cached = await findCachedLaravelConfig(packageRoot, settings)
  if (!cached) return
  const consequence =
    'and Codebook would name the wrong database and could not hide its password'
  throw laravelRefusal(
    'config-cached',
    'setting' in cached
      ? `Laravel's configuration is cached in the file that \`${cached.setting}\` names in an .env file or in phpServer.env, so the application takes its settings from there, ${consequence}. Delete that file, then start again.`
      : `Laravel's configuration is cached (\`${cached.path}\`), so the application does not read its .env file, ${consequence}. Run \`php artisan config:clear\` in "${named}", then start again.`,
    { packageRoot: named },
  )
}

/** Finds the real file of every PHP stop and compares its bytes with the cited ones; a stop keeps its place among all declared ones. */
async function checkStopFiles(
  workspace: string,
  declared: readonly DeclaredPhpStop[],
  signal: AbortSignal,
): Promise<CheckedRustStop[]> {
  const indexOf = (position: number): number =>
    declared[position]?.declaredIndex ?? position
  const refuse = (message: string, details: Record<string, unknown>) =>
    laravelRefusal('stop-file', message, details)
  const checked = await resolveRustDeclaredStops(
    workspace,
    declared.map(({ source, inspections }) => ({ ...source, inspections })),
    signal,
    (root, path, hash, position) =>
      checkDeclaredSourceFile(
        root,
        { path, hash },
        `Stop ${indexOf(position)} source`,
        refuse,
      ),
  )
  const stops = checked.map((stop) => ({ ...stop, index: indexOf(stop.index) }))
  assertOneStopPerLine(stops, refuse)
  return stops
}

/**
 * Checks a Laravel application and this machine before the learner is asked, and gives what the page's servers start with.
 *
 * Why it exists: everything that would let the run fail halfway, pause nowhere, take the learner's own dev server away or show a secret is refused here, with what to do, before a question opens. Nothing of the project runs: PHP reads its files, and the address in `public/hot` is asked once, where the scripts of the page depend on it ({@link chooseLaravelScripts}).
 * Called at the start of a `laravel-dev` run and of the server of a saved session, and once more by {@link planLaravelRunAgain}.
 *
 * @param input - The repository, the application's folder, the declaration, PHP's environment, the run's secrets, the question to PHP about its lines, and the signal that ends the checks.
 * @returns The plan. `stops[n].index` is the stop's place among all declared stops of the run.
 * @throws `LARAVEL_REFUSED` with the reason, `PREREQUISITE_MISSING` for PHP or Xdebug, `SOURCE_CHANGED` for a stop whose file holds other bytes than the article.
 * @example (await planLaravelRun(input)).laravelVersion // => '13.41.0'
 */
export async function planLaravelRun(
  input: LaravelPlanInput,
): Promise<LaravelPlan> {
  const { configuration, environment, readCodeLines, secrets, signal } = input
  signal.throwIfAborted()
  const workspace = await realpath(input.workspace)
  const packageRoot = await realpath(input.package.packageRoot)
  const named = input.package.packageRootRelative
  const folder = { packageRoot, named }
  const { laravelVersion, serverScript } = await checkApplication(folder)
  const declared = declaredPhpStopsOf(configuration)
  const php = await findPhp(input, packageRoot, declared.length > 0)
  // From here on every sentence can be masked.
  const settings = await secrets.read({
    root: workspace,
    packageRoot,
    settings: [],
    refuseUnreadable: unreadableLaravelSettings,
  })
  const declaredSettings = configuration?.phpServer?.env ?? {}
  const everySetting = [
    ...settings,
    ...Object.entries(declaredSettings).map(([name, value]) => ({
      name,
      value,
    })),
  ]
  await refuseCachedConfiguration(folder, everySetting)
  const keyNotes = await laravelKeyNotes(packageRoot, declaredSettings)
  const choice = await chooseLaravelScripts({
    application: { ...input.package, packageRoot },
    configuration,
    citations: input.citations,
    node: input.node,
    signal,
  })
  const stops = await checkStopFiles(workspace, declared, signal)
  if ('xdebug' in php)
    await checkPhpStopLines(stops, {
      installation: php,
      environment,
      readCodeLines,
      signal,
      refuse: laravelRefusal,
    })
  return {
    workspace,
    packageRoot,
    packageRootRelative: named,
    laravelVersion,
    serverScript,
    php,
    stops,
    compiledViews: compiledViewFolders(everySetting),
    ...choice,
    notes: [...keyNotes, ...choice.notes],
  }
}

/**
 * Plans a run once more after the learner agreed, and refuses the start when `php` is no longer the one that the question named.
 *
 * Why it exists: the question can stand open for minutes. Meanwhile a setting can have got a new secret, the configuration can have been cached, the learner's own dev server can have been started, and the file of a stop can have been written.
 * Called right after the learner's answer, before anything starts.
 * @param input - As for {@link planLaravelRun}.
 * @param agreed - The plan the question was made of.
 * @returns The plan that holds now.
 * @throws As {@link planLaravelRun}, `LARAVEL_SERVER_FAILED` (`binary-changed`) for another PHP or Xdebug, and `LARAVEL_REFUSED` (`vite-missing`) when the scripts would come from elsewhere than the question said; nothing of the project ran.
 * @example const plan = await planLaravelRunAgain(input, agreed)
 */
export async function planLaravelRunAgain(
  input: LaravelPlanInput,
  agreed: LaravelPlan,
): Promise<LaravelPlan> {
  const plan = await planLaravelRun(input)
  assertAgreedPhp(agreed.php, plan.php, {
    code: 'LARAVEL_SERVER_FAILED',
    subject: 'application',
  })
  if (plan.scripts.from !== agreed.scripts.from)
    throw laravelRefusal(
      'vite-missing',
      `The Vite dev server of the project ${plan.scripts.from === 'dev-server' ? 'can be started now, which it could not' : 'can no longer be started, as it could'} when you were asked. Start the run again, so that the question is true.`,
      { packageRoot: plan.packageRootRelative },
    )
  return plan
}
