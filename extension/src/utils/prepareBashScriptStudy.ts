import type { BashScriptConfiguration } from '../bashScriptConfigSchemas'
import { BASH_SCRIPT_PROFILE } from '../constants'
import type { RepositoryBookStore } from '../repositoryBook'

import { hashWithoutArguments } from './hashWithoutArguments'
import {
  prepareNodeServerStudy,
  type StudyPreparationControl,
} from './prepareNodeServerStudy'

/**
 * Pins a `bash-script` run's declared stops to the retained article before anything of the project runs.
 * Called by `StudyService` first.
 * @param configuration - The parsed declaration.
 * @param books - The workspace's articles.
 * @param control - The preparation's cancellation and deadline.
 * @param now - The clock.
 * @returns The declaration with its hash, which no argument can be guessed from, and the pinned article node.
 * @example const prepared = await prepareBashScriptStudy(configuration, books, control)
 */
export async function prepareBashScriptStudy(
  configuration: BashScriptConfiguration,
  books: RepositoryBookStore,
  control: StudyPreparationControl,
  now = Date.now,
) {
  const prepared = await prepareNodeServerStudy(
    configuration,
    books,
    control,
    now,
    'Bash script',
    BASH_SCRIPT_PROFILE,
  )
  return {
    ...prepared,
    configurationHash: hashWithoutArguments(configuration),
  }
}
