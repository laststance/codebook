import {
  MIN_NODE_MAJOR_VERSION,
  MS_PER_MINUTE,
  PROJECT_BUILD_SILENCE_TIMEOUT_MS,
  PROJECT_BUILD_TIMEOUT_MS,
} from './constants'

/** When a build of the project's own is ended; read by the help of every run that builds something first. */
export const PROJECT_BUILD_LIMIT_HELP = `is ended when it has written nothing for ${PROJECT_BUILD_SILENCE_TIMEOUT_MS / MS_PER_MINUTE} minutes, or after ${PROJECT_BUILD_TIMEOUT_MS / MS_PER_MINUTE} minutes in all`

/** What builds and packs a checked-out library, in the words the help of every run with `library` shares, so a chat reads one account whatever starts the Example. */
export const LIBRARY_BUILD_HELP = {
  build: `Codebook builds the library with the repository's own package manager: pnpm, npm, Yarn or Bun, by the packageManager field of the root package.json, else by the lockfile at the root, else npm. It runs the library's build script; without one, the script that a name like build:js, compile, bundle or dist gives away, then the build script of the repository's root, then the script a package manager runs before it publishes (prepack, prepublishOnly, prepare). Nothing is built when the files the library's package.json names are kept in Git. The editor's question names the command. Codebook then packs the library into the run's private folder, without its lifecycle scripts; only Yarn 2 and later always runs prepack when it packs. The external Node ${MIN_NODE_MAJOR_VERSION} or later comes first on PATH.`,
  limit: `The build with its pack ${PROJECT_BUILD_LIMIT_HELP}. Codebook never installs packages.`,
  dependency:
    "The Example may list the library itself or reach it through any package installed for it; then the facts add reachedThrough (at most 16 of the Example's own dependencies, sorted) and reachedThroughCount, and the run's sentence says that the library was reached through them: that is what the installed packages declare, never an observed import.",
} as const
