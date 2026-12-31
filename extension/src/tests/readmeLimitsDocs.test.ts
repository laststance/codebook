import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'

import {
  LEARNING_SUMMARY_LIMITS,
  PROGRAM_RUNNING_TIMEOUT_MS,
  PROJECT_BUILD_SILENCE_TIMEOUT_MS,
  PROJECT_BUILD_TIMEOUT_MS,
  REPOSITORY_CHUNK_LIMIT_BYTES,
  REPOSITORY_DISCOVERY_LIMIT_BYTES,
  REPOSITORY_GIT_LIMIT_BYTES,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  REPOSITORY_LISTING_TIMEOUT_MS,
  REPOSITORY_MAP_LIMIT_BYTES,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SETUP_TIMEOUT_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
  RUST_WHOLE_RUN_TIMEOUT_MS,
  SOURCE_WHOLE_ANSWER_LIMIT_BYTES,
  SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS,
  SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
  SWIFT_WHOLE_RUN_TIMEOUT_MS,
  WIKI_RUN_SILENCE_LIMIT_MS,
} from '../constants'

/** Reads a number as the README writes it, also the ones it writes as words. */
const numberOf = (written: string): number =>
  ({ five: 5, ten: 10 })[written] ?? Number(written.replaceAll(',', ''))

const MINUTE = 60_000
const SECOND = 1_000
const MIB = 1_048_576
const KIB = 1_024

/** Where the README names a limit: its number stands in the group, and each place must hold the constant's. */
const LIMITS: readonly {
  limit: string
  places: RegExp
  is: number
}[] = [
  {
    limit: 'the time a program of the learner may run outside its pauses',
    places: /may run for (\S+) \w+(?: outside its pauses|, its pauses)/g,
    is: PROGRAM_RUNNING_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the same time, as a run of a script, a crate or a binary says it',
    places:
      /(?:is limited to|the test ran for) (\S+) minutes (?:of running time outside|in all, outside)/g,
    is: PROGRAM_RUNNING_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the time one listing of Vitest may take',
    places: /Each Vitest listing of a start may take (\S+) minutes/g,
    is: PROGRAM_RUNNING_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the time of a Rust run in all',
    places:
      /(?:`run-deadline` \(|outside pauses,? and (?:to )?)(\S+) minutes in all/g,
    is: RUST_WHOLE_RUN_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the time of a Swift run in all',
    places: /its question, build and pauses, ends after (\S+) minutes/g,
    is: SWIFT_WHOLE_RUN_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the time of every other run in all',
    places: /ends at Codebook's run deadline, (\S+) minutes after its start/g,
    is: REPOSITORY_RUN_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the time an application has to get ready',
    places: /reparation has (\S+) minutes in all/g,
    is: REPOSITORY_SETUP_TIMEOUT_MS / MINUTE,
  },
  {
    limit: "the build of a project's library or extension",
    places: /written nothing for \S+ minutes, or after (\S+) minutes in all/g,
    is: PROJECT_BUILD_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the silence of that build',
    places: /written nothing for (\S+) minutes, or after/g,
    is: PROJECT_BUILD_SILENCE_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the build of a crate',
    places: /After a build limit \((\S+) minutes in all/gi,
    is: RUST_BUILD_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the silence of Cargo',
    places: /or (\S+) minutes in which Cargo wrote nothing/g,
    is: RUST_BUILD_SILENCE_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the build of a Swift package',
    places: /The build of a package may take (\S+) minutes/g,
    is: SWIFT_PACKAGE_BUILD_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the silence of that build',
    places: /and (\S+) minutes without a line of output/g,
    is: SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS / MINUTE,
  },
  {
    limit: 'the silence of a Wiki run',
    places: /nothing (?:is|was) written for (\S+) minutes/g,
    is: WIKI_RUN_SILENCE_LIMIT_MS / MINUTE,
  },
  {
    limit: 'the size of a source',
    places:
      /(?:source may have up to|citable sources of up to|resources allow a source ≤) ?(\S+) MiB/g,
    is: REPOSITORY_SOURCE_LIMIT_BYTES / MIB,
  },
  {
    limit: 'the size of a source that is answered whole',
    places: /`codebook_source` answers one above (\S+) KiB only in ranges/g,
    is: SOURCE_WHOLE_ANSWER_LIMIT_BYTES / KIB,
  },
  {
    limit: 'the size of the script a stop runs in',
    places: /the script a stop runs in ≤(\S+) MiB/g,
    is: REPOSITORY_JAVASCRIPT_LIMIT_BYTES / MIB,
  },
  {
    limit: 'the size of its source map',
    places: /its source map ≤(\S+) MiB/g,
    is: REPOSITORY_MAP_LIMIT_BYTES / MIB,
  },
  {
    limit: 'the size of a chunk',
    places: /webpack chunks ≤(\S+) MiB each/g,
    is: REPOSITORY_CHUNK_LIMIT_BYTES / MIB,
  },
  {
    limit: 'the size of all chunks of one search',
    places: /MiB each, ≤(\S+) MiB total/g,
    is: REPOSITORY_DISCOVERY_LIMIT_BYTES / MIB,
  },
  {
    limit: 'the list of names of a repository',
    places: /list of names is larger than (\S+) MiB/g,
    is: REPOSITORY_GIT_LIMIT_BYTES / MIB,
  },
  {
    limit: 'the time Git has to list them',
    places: /when Git does not answer within (\S+) seconds/g,
    is: REPOSITORY_LISTING_TIMEOUT_MS / SECOND,
  },
  {
    limit: 'the size of a learning summary',
    places: /a saved summary is bounded by its size \((\S+) KiB\)/g,
    is: LEARNING_SUMMARY_LIMITS.bytes / KIB,
  },
]

// Value: protects=a learner who plans with a limit the README names: the time a test, a script or a build may take, the size of a file; fails_when=a constant changes and a sentence keeps the old number, or the sentence that names a limit is gone; no_claim=the words around the numbers, and a limit that no row here names
test('each limit of a run, a build and a file reads in the README as Codebook keeps it', async () => {
  // Arrange
  const readme = await readFile(resolve(__dirname, '../../README.md'), 'utf8')

  // Act
  const read = LIMITS.map(({ limit, places }) => ({
    limit,
    written: [
      ...new Set([...readme.matchAll(places)].map(([, n]) => numberOf(n!))),
    ],
  }))

  // Assert
  assert.deepEqual(
    read,
    LIMITS.map(({ limit, is }) => ({ limit, written: [is] })),
  )
})
