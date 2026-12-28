import {
  MILLISECONDS_PER_SECOND,
  NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
  NEXT_PACKAGE_DISCOVERY_MANIFEST_LIMIT,
  REPOSITORY_GIT_TIMEOUT_MS,
} from '../constants'

import type { NextPackageTruncationReason } from './scanNextPackages'

/** A list of applications `codebook_status` can cut, as {@link describePackagesTruncation} names it. */
type TruncatedPackageList = {
  /** What the list holds: `Vite apps`. */
  apps: string
  /** The name or the ending of the files the applications are found by: `package.json`, `.html`. */
  file: string
  /** The field of a configuration that names an application's folder: `packageRoot`. */
  declaredAs: string
}

/** Words a reason from the limits themselves, so the sentence cannot say another number than the search uses. */
function reasonWords(
  reason: NextPackageTruncationReason,
  { apps, file }: TruncatedPackageList,
): string {
  switch (reason) {
    case 'limit':
      return `more than ${NEXT_PACKAGE_DISCOVERY_APP_LIMIT} ${apps} were found, and only the ${NEXT_PACKAGE_DISCOVERY_APP_LIMIT} nearest to the root are listed`
    case 'manifest-cap':
      return `more than ${NEXT_PACKAGE_DISCOVERY_MANIFEST_LIMIT} ${file} files were found, and only the ${NEXT_PACKAGE_DISCOVERY_MANIFEST_LIMIT} nearest to the root were read`
    case 'deadline':
      return `the ${REPOSITORY_GIT_TIMEOUT_MS / MILLISECONDS_PER_SECOND} seconds for the search were over`
    case 'skipped-path':
      return `a folder or a ${file} file could not be read, is a link, is too large, or has a name that no configuration can hold`
    case 'git-failed':
      return 'Git could not list the tracked files'
  }
}

/**
 * Words why a list of applications in `codebook_status` is incomplete, and how the chat names one that is missing from it.
 *
 * Why it exists: a list that was cut without a word reads as if the repository held nothing else. Called by {@link readStatusAdapterReadiness} for each adapter's `packages` and by {@link readWxtProjectStatus} for `wxtProjects`.
 *
 * @param list - What the list holds and how its applications are declared.
 * @param reason - Why the search left some out.
 * @returns Two sentences the chat can relay and act on.
 * @example describePackagesTruncation({ apps: 'Vite apps', file: 'package.json', declaredAs: 'packageRoot' }, 'deadline') // => 'The list of Vite apps is incomplete: the 5 seconds for the search were over. If …'
 */
export function describePackagesTruncation(
  list: TruncatedPackageList,
  reason: NextPackageTruncationReason,
): string {
  return `The list of ${list.apps} is incomplete: ${reasonWords(reason, list)}. If the one the question is about is not listed, find its folder in the repository's files, declare that folder as ${list.declaredAs} and let the start check it.`
}
