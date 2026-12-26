import { extname } from 'node:path'

import { isNamedForSecrets } from './isNamedForSecrets'
import { sourceExclusion } from './sourceExclusion'

/** Hidden folders in which a repository keeps what its hosts and tools run on their own. No other hidden folder is read. */
const SETTINGS_FOLDERS: ReadonlySet<string> = new Set([
  '.github',
  '.gitea',
  '.forgejo',
  '.circleci',
  '.buildkite',
  '.azure-pipelines',
  '.woodpecker',
  '.semaphore',
  '.changeset',
  '.codesandbox',
  '.husky',
  '.storybook',
])
/** Hidden files that set up a tool or a host. `.env`, `.npmrc`, `.yarnrc.yml` and every other hidden file stay closed: they can hold a credential. */
const HIDDEN_SETTINGS_FILE =
  /^\.(?:(?:babel|commitlint|eslint|lintstaged|mocha|prettier|release|stylelint|sw)rc(?:\.[a-z]+)?|(?:release-it|size-limit)\.[a-z]+|(?:appveyor|cirrus|drone|gitlab-ci|travis|woodpecker)\.ya?ml|(?:docker|eslint|git|npm|prettier|stylelint)ignore|browserslistrc|c8rc\.json|editorconfig|gitattributes|node-version|nvmrc|nycrc)$/
/** Extensions of settings, build files and schemas that no list of code names. */
const SETTINGS_EXTENSIONS: ReadonlySet<string> = new Set([
  '.yml',
  '.yaml',
  '.gradle',
  '.cmake',
  '.mk',
  '.graphql',
  '.gql',
  '.prisma',
  '.proto',
  '.scss',
  '.sass',
  '.less',
])
/** Build files that are known by their name. */
const BUILD_FILE =
  /^(?:(?:Containerfile|Dockerfile)(?:\.[\w-]+)?|CMakeLists\.txt|GNUmakefile|Gemfile|Jenkinsfile|Justfile|Makefile|Procfile|Rakefile|go\.mod|justfile|makefile|requirements\.txt)$/

/**
 * Tells whether a path is a workflow, a setting or a build file that a question about the Wiki may be answered from.
 *
 * Why: what is tested, built and published stands in `.github/workflows` and in dotted settings files, which {@link sourceExclusion} closes for a live explanation; a Wiki cites them, and its question box said that the source does not settle what they settle.
 * Called by {@link indexedWikiSourceKindOf} for a path the Wiki's manifest lists. The lists name what is open, so an unknown hidden file stays closed; a file named for a secret, a lockfile and generated output stay closed too.
 *
 * @param path - Project-relative path with `/` separators.
 * @returns `true` for a file whose place or name is one of the lists above.
 * @example
 * isWikiSettingsPath('.github/workflows/test.yml') // => true
 * isWikiSettingsPath('docker-compose.yml')         // => true
 * isWikiSettingsPath('.env')                       // => false
 * isWikiSettingsPath('.npmrc')                     // => false
 */
export function isWikiSettingsPath(path: string): boolean {
  if (sourceExclusion(path) === 'invalid-path' || isNamedForSecrets(path))
    return false
  const segments = path.split('/')
  const name = segments.at(-1)!
  const isKnownHidden = segments.every(
    (segment, index) =>
      !segment.startsWith('.') ||
      (index < segments.length - 1
        ? SETTINGS_FOLDERS.has(segment)
        : HIDDEN_SETTINGS_FILE.test(segment)),
  )
  if (!isKnownHidden) return false
  // Judged without its dots, a path is excluded only for what it holds: generated output, a secret's name, a lockfile.
  const exclusion = sourceExclusion(
    segments.map((segment) => segment.replace(/^\./, '')).join('/'),
  )
  if (exclusion === undefined) return true
  return (
    exclusion === 'unsupported-extension' &&
    (name.startsWith('.') ||
      segments.at(-2) === '.husky' ||
      SETTINGS_EXTENSIONS.has(extname(name).toLowerCase()) ||
      BUILD_FILE.test(name))
  )
}
