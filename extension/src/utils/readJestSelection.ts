import { realpath } from 'node:fs/promises'

import { z } from 'zod'

import { StudyError } from '../errors'

import { isInsideFolder } from './isInsideFolder'
import { parseJsonText } from './parseJsonText'
import { repositoryPosixPath } from './repositoryPosixPath'

/** What decides which files a Jest project runs, as Jest shows it and takes it again. */
const fileChoiceSchema = z.object({
  rootDir: z.string(),
  roots: z.array(z.string()),
  testMatch: z.array(z.string()),
  testRegex: z.array(z.string()),
  testPathIgnorePatterns: z.array(z.string()),
  modulePathIgnorePatterns: z.array(z.string()),
  moduleFileExtensions: z.array(z.string()),
  haste: z.looseObject({}),
  filter: z.string().optional(),
})
const shownConfigSchema = z.object({
  configs: z
    .array(
      fileChoiceSchema.extend({
        displayName: z.object({ name: z.string() }).optional(),
        testRunner: z.string(),
        runner: z.string(),
      }),
    )
    .min(1),
})
const listedFilesSchema = z.array(z.string())
/** One project of a Jest configuration; a configuration without `projects` is one project. */
type JestProject = z.infer<typeof shownConfigSchema>['configs'][number]

/** Which project of a Jest configuration runs the cited test, and the module that runs its test functions. */
type JestSelection = {
  /** The project's display name, where the run has to name it. */
  project?: string
  /** The project's own `testRunner` module: a file of `jest-circus`. */
  runnerModule: string
}

/** Why a command of Jest does not run the cited test; another script of the package may run it. */
type JestRefusal = { refusal: string }

/** Asks Jest with extra arguments and gives what it printed, read by `read`; `config` takes the place of the script's options and of the declared configuration. */
type AskJest = <Answer>(
  task: string,
  extraArguments: readonly string[],
  read: (text: string) => Answer | undefined,
  config?: string,
) => Promise<Answer>

/**
 * Finds the JSON that Jest prints among what the project's configuration printed.
 * Called with every answer of Jest.
 *
 * Why the form is needed: a configuration prints what it likes, also lines that begin with a bracket (`[dotenv@17.2.3] injecting env (2) from .env`). Jest's own value stands on one line, or ends with a line that begins with its closing bracket.
 *
 * @param text - What Jest wrote to its standard output.
 * @param schema - The form of the answer.
 * @returns The last value of this form, since Jest answers once the configuration is loaded; `undefined` when the text holds none.
 * @example readPrintedJson('[app] ready\n["/repo/a.test.ts"]', z.array(z.string())) // => ['/repo/a.test.ts']
 */
function readPrintedJson<Answer>(
  text: string,
  schema: z.ZodType<Answer>,
): Answer | undefined {
  const lines = text.split('\n')
  const placesOf = (bracket: RegExp): number[] =>
    lines.flatMap((line, index) => (bracket.test(line) ? index : [])).reverse()
  const ends = placesOf(/^[\]}]/)
  for (const start of placesOf(/^[[{]/))
    for (const end of [start, ...ends.filter((place) => place > start)]) {
      const value = parseJsonText(lines.slice(start, end + 1).join('\n'))
      const answer = value === undefined ? undefined : schema.safeParse(value)
      if (answer?.success) return answer.data
    }
  return undefined
}

/** Names the projects a start can declare. @example projectNamesOf([{ displayName: { name: 'node' } }]) // => '"node"' */
function projectNamesOf(projects: readonly JestProject[]): string {
  return projects
    .flatMap(({ displayName }) => displayName?.name ?? [])
    .map((name) => JSON.stringify(name))
    .join(', ')
}

/** Refuses a start before anything runs. Called by the checks below. @example refuse('Jest has no project named "web".') */
function refuse(sentence: string): never {
  throw new StudyError(
    'INVALID_CONFIGURATION',
    `node-test preparation refused: ${sentence}`,
  )
}

/**
 * Asks Jest whether it runs the cited file, in all its projects or in one.
 * Called by {@link projectsHolding}.
 *
 * @param testFile - The cited test's real path.
 * @param ask - How to ask Jest.
 * @param project - The project; without one, all.
 * @returns Whether Jest lists the file.
 * @example await listsTest('/repo/src/a.test.ts', ask, project) // => false for a project whose testMatch leaves the file out
 */
async function listsTest(
  testFile: string,
  ask: AskJest,
  project?: JestProject,
): Promise<boolean> {
  const name = project?.displayName?.name
  const files = await ask(
    'list the cited test file',
    [
      '--listTests',
      '--json',
      ...(name === undefined ? [] : [`--selectProjects=${name}`]),
      '--runTestsByPath',
      testFile,
    ],
    (text) => readPrintedJson(text, listedFilesSchema),
    // Jest selects a project by its name alone, so one without a name is asked as a configuration of its own.
    project && name === undefined ? fileChoiceOf(project) : undefined,
  )
  const realPaths = await Promise.all(files.map((file) => realpath(file)))
  return realPaths.includes(testFile)
}

/** Writes what decides a project's files as a configuration, which Jest takes as `--config`. Called by {@link listsTest}. @example fileChoiceOf(project) // => '{"rootDir":"/repo","testMatch":["**\/*.test.js"],…}' */
function fileChoiceOf(project: JestProject): string {
  const { testMatch, testRegex, ...choice } = fileChoiceSchema.parse(project)
  return JSON.stringify({
    ...choice,
    // Jest shows both and takes one.
    ...(testRegex.length > 0 ? { testRegex } : { testMatch }),
  })
}

/**
 * Finds which of the projects around the cited file run it.
 * Called by {@link readJestSelection}. Jest lists a file once, whichever projects run it, so several projects are asked one by one.
 *
 * @param candidates - The projects that may run the file.
 * @param isDeclared - Whether the start names the project; else the candidates are all projects with the file in their roots.
 * @param testFile - The cited test's real path.
 * @param ask - How to ask Jest.
 * @returns The projects that run the file.
 * @example await projectsHolding(projects, false, '/repo/src/a.test.ts', ask) // => the projects "node" and "web"
 */
async function projectsHolding(
  candidates: readonly JestProject[],
  isDeclared: boolean,
  testFile: string,
  ask: AskJest,
): Promise<JestProject[]> {
  // The whole configuration answers for the only project that can have the file.
  if (candidates.length === 1 && !isDeclared)
    return (await listsTest(testFile, ask)) ? [...candidates] : []
  const holding: JestProject[] = []
  for (const candidate of candidates)
    if (await listsTest(testFile, ask, candidate)) holding.push(candidate)
  return holding
}

/**
 * Refuses a file that several projects run: the cited test would run once in each.
 * Called by {@link readJestSelection}.
 *
 * @param cited - The file, relative to the repository.
 * @param holding - The projects that run it.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} that says how to choose one of them.
 * @example assertOneProject('src/a.test.ts', [node, web]) // throws '… Declare one of them as project.'
 */
function assertOneProject(
  cited: string,
  holding: readonly JestProject[],
): void {
  if (holding.length < 2) return
  const names = projectNamesOf(holding)
  const nameless = holding.filter(({ displayName }) => !displayName).length
  const without = `${nameless} without a displayName`
  if (nameless === 0)
    refuse(
      `${cited} belongs to several Jest projects, so it would run once in each: ${names}. Declare one of them as project.`,
    )
  refuse(
    `${cited} belongs to ${holding.length} Jest projects, so it would run once in each: ${names ? `${names} and ${without}` : without}. ${names ? 'Declare one with a name as project, or the' : 'Declare the'} configuration file of one project alone as config.`,
  )
}

/**
 * Refuses a project whose tests another program than Jest's own runs: Codebook follows the events of jest-circus in the one process of jest-runner.
 * Called by {@link readJestSelection}.
 *
 * @param root - The opened repository.
 * @param project - The project.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming the other program.
 * @example assertFollowed('/repo', project) // throws for testRunner "jest-jasmine2"
 */
function assertFollowed(root: string, project: JestProject): void {
  if (!project.testRunner.includes('jest-circus'))
    refuse(
      `this Jest project runs its test functions with ${repositoryPosixPath(root, project.testRunner)}, and Codebook follows only jest-circus, Jest's own test runner since version 27. Set testRunner to "jest-circus/runner", or leave it out.`,
    )
  if (!project.runner.includes('jest-runner'))
    refuse(
      `this Jest project starts its test files with ${repositoryPosixPath(root, project.runner)} instead of Jest's own runner, and Codebook cannot follow a test there.`,
    )
}

/**
 * Finds the one Jest project that runs the cited test, by asking Jest itself.
 *
 * Why it exists: only Jest knows which files its `testMatch`, `testRegex`, `roots` and `projects` select, and a file that two projects run would run twice.
 * Called by {@link planPackageTestExecution} before the run's history begins.
 *
 * @param input - The repository, the cited test, the declared project, how to ask Jest, and the advice of a refusal.
 * @returns
 * - The project to name and its test runner module
 * - Why this command does not run the file: no project of this name, or none that takes the file
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} for a file that belongs to several projects, and for a project that another program than Jest's own runner runs.
 * @example await readJestSelection({ root: '/repo', testFile: '/repo/src/a.test.ts', advice, ask }) // => { runnerModule: '/repo/node_modules/jest-circus/build/runner.js' }
 */
export async function readJestSelection(input: {
  root: string
  testFile: string
  project?: string
  /** What to declare instead, where Jest leaves the file out. */
  advice: string
  ask: AskJest
}): Promise<JestSelection | JestRefusal> {
  const { root, testFile, project, advice, ask } = input
  const cited = repositoryPosixPath(root, testFile)
  const { configs } = await ask(
    'show its configuration',
    ['--showConfig'],
    (text) => readPrintedJson(text, shownConfigSchema),
  )
  const candidates = await projectsAround(configs, testFile, project)
  if (candidates.length === 0)
    return {
      refusal:
        project === undefined
          ? `no Jest project of this configuration has ${cited} in its roots. ${advice}`
          : `Jest has no project named ${JSON.stringify(project)}. Its projects are: ${projectNamesOf(configs) || 'none with a name'}.`,
    }
  const holding = await projectsHolding(
    candidates,
    project !== undefined,
    testFile,
    ask,
  )
  const [chosen] = holding
  if (!chosen)
    return {
      refusal: `Jest does not run ${cited}${project === undefined ? '' : ` in the project ${JSON.stringify(project)}`}: its testMatch, testRegex or testPathIgnorePatterns leaves the file out. ${advice}`,
    }
  assertOneProject(cited, holding)
  assertFollowed(root, chosen)
  return {
    ...(configs.length > 1 && chosen.displayName
      ? { project: chosen.displayName.name }
      : {}),
    runnerModule: chosen.testRunner,
  }
}

/**
 * Narrows the projects down to those that may run the cited test: the declared one, or all whose roots lie around the file.
 * Called by {@link readJestSelection}.
 *
 * @param projects - The projects Jest showed.
 * @param testFile - The cited test's real path.
 * @param declared - The declared project's name.
 * @returns The projects, in Jest's order.
 * @example await projectsAround(projects, '/repo/packages/a/a.test.ts', undefined) // => the project whose root is /repo/packages/a
 */
async function projectsAround(
  projects: readonly JestProject[],
  testFile: string,
  declared: string | undefined,
): Promise<JestProject[]> {
  if (declared !== undefined)
    return projects.filter(({ displayName }) => displayName?.name === declared)
  const around: JestProject[] = []
  for (const project of projects) {
    const roots = await Promise.all(
      project.roots.map((folder) => realpath(folder).catch(() => folder)),
    )
    if (roots.some((folder) => isInsideFolder(folder, testFile)))
      around.push(project)
  }
  return around
}
