import {
  ACTIVE_TIMEOUT_MS,
  CONFIGURED_OBSERVATION_LIMIT,
  PHP_TEST_ADAPTERS,
  PHP_TEST_MINIMUM_EXTENSION_VERSION,
  PHP_TEST_PROFILE,
  PROGRAM_RUNNING_TIMEOUT_MS,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
} from './constants'

/**
 * Describes the `php-test` profile for `codebook_status`: what it runs, its limits, what is missing here, and that a run is saved.
 * Called by `StudyService.status`.
 * @param prerequisites - Whether a test can run on this machine, what is missing, and the versions the passive check of PHP read, never a path.
 * @returns The profile's entry in `codebook_status.profiles`.
 * @example describePhpTestProfile({ ready: true, missing: [] }).id // => 'php-test'
 */
export function describePhpTestProfile(prerequisites: {
  ready: boolean
  missing: string[]
  phpVersion?: string
  xdebugVersion?: string
  hasComposerFile?: boolean
}) {
  return {
    id: PHP_TEST_PROFILE,
    title: 'Repository PHP test',
    description:
      "Run one PHP test of the repository, of a PHPUnit class or written with Pest, named by its file and its method or title, after the learner confirms: Codebook's own `codebook-php` debugger pauses it through the machine's Xdebug 3 at declared lines of the test and of the repository's code it calls, beside the test's live report.",
    adapter: 'phpunit',
    // `adapter` stays PHPUnit's for older readers.
    adapters: [...PHP_TEST_ADAPTERS],
    helpUri: 'codebook://help/php-test',
    minimumExtensionVersion: PHP_TEST_MINIMUM_EXTENSION_VERSION,
    configurationVersions: [1],
    requiresConfiguration: true,
    actions: [],
    items: [],
    expectations: [],
    requiredLinks: [],
    capturePhases: [],
    limits: {
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      testRunningTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS,
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      sourceBytes: { php: REPOSITORY_SOURCE_LIMIT_BYTES },
      stops: CONFIGURED_OBSERVATION_LIMIT,
      inspections: REPOSITORY_INSPECTION_LIMIT,
    },
    prerequisites: {
      ...prerequisites,
      repositoryChecks:
        "The project's PHPUnit or Pest, the test's class and method or its title, and every stop's line are checked when `php-test` starts, never during `codebook_status`. Codebook installs nothing. The learner confirms one run in an editor dialog before the test starts.",
    },
    recording: {
      available: true,
      reason:
        "A PHP test run is saved as a PHP test replay by Save learning replay or codebook_explain_node_history (see codebook://help/php-test, section save): the test's output, the executed source, the stack and values of each stop, and the exit code. It has no application video.",
    },
  }
}
