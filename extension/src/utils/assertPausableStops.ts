import { extname } from 'node:path'

import { PAUSABLE_SOURCE_EXTENSIONS } from '../constants'
import { StudyError } from '../errors'

/**
 * Refuses a run with a stop in a file no debugger pauses in, before anything starts: an article may cite every text file of the repository, a schema or a workflow among them.
 *
 * Called by {@link prepareRepositoryStudy} for a browser run and by {@link pinCitedBookNode} for every other one. A run kind that pauses in fewer languages refuses the rest itself.
 *
 * @param stops - The declared stops.
 * @throws `INVALID_CONFIGURATION` that names the first such file and what to do instead. A file without an extension passes: it can be a Bash script, which its own run checks.
 * @example assertPausableStops([{ path: 'db/schema.sql' }]) // throws 'A run cannot pause in db/schema.sql: …'
 */
export function assertPausableStops(
  stops: ReadonlyArray<{ path: string }>,
): void {
  const stop = stops.find(({ path }) => {
    const extension = extname(path).toLowerCase()
    return extension !== '' && !PAUSABLE_SOURCE_EXTENSIONS.includes(extension)
  })
  if (stop)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `A run cannot pause in ${stop.path}: stops lie in ${PAUSABLE_SOURCE_EXTENSIONS.join(', ')} files and in Bash scripts without an extension. Declare the stop in the code that uses this file, and cite the file in the article without a stop.`,
    )
}
