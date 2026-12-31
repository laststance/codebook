#!/usr/bin/env node
// Merges one pull request the way AGENTS.md's Delivery section asks (Cycle 0068, Implementation 3): only a PR whose exact
// head has a passing exact-HEAD gate summary and passing CI, merged with `--match-head-commit`, then the local `main`
// fast-forwarded to `origin/main`. Every `gh` and `git` call goes through one injected command runner.

import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { GATE_CHECKS } from './gate.mjs'
import {
  CommandRefusal,
  EXIT,
  redactSecrets,
  runCommandLine,
} from './utils/commandContract.mjs'
import { isRunAsScript } from './utils/isRunAsScript.mjs'

/** The repository whose pull requests this command merges. */
const REPOSITORY_SLUG = 'laststance/codebook'

/** The only base branch a PR may merge into. */
const BASE_BRANCH = 'main'

/** Output limit of one `gh`/`git` call (bytes): a paginated check-run list is large. */
const COMMAND_OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024

/** Time limit of one `gh`/`git` call (ms): a stalled network or prompt must end as a failed call, not hang. */
const COMMAND_TIMEOUT_MS = 120_000

/** Conclusions that count as a pass for a workflow run, a check run or a commit status. */
const PASSING_CONCLUSIONS = ['success', 'neutral', 'skipped']

/**
 * Names of the hosted reviews whose check runs and commit statuses are listed but never gate a merge: AGENTS.md says a merge waits for no hosted review.
 * `CodeRabbit` posts a check run; `Devin Review` posts a commit status, `failure` when it skips a diff over its size limit (PR 387).
 */
const NON_GATING_CHECK_NAMES = Object.freeze(['CodeRabbit', 'Devin Review'])

/** Folder of the workflow files, relative to the repository root; a run's `path` names a file in it. */
const WORKFLOW_DIRECTORY = '.github/workflows'

/** The command that makes the gate summary this command reads. */
const GATE_COMMAND = 'pnpm --dir extension gate'

/** The repository root, found from this script's own path (`extension/scripts/merge-pr.mjs`). */
const SCRIPT_REPOSITORY_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)

/** Text printed by `--help`: usage, prerequisites, one example, exit codes and error codes. */
export const HELP_TEXT = `Usage: node extension/scripts/merge-pr.mjs <pr> [--dry-run]

Merges pull request <pr> with "gh pr merge <pr> --squash --match-head-commit <head>" only when
  - the PR is open, not a draft, and targets main;
  - this checkout is at the PR head (its workflow files and gate summary are read here);
  - artifacts/gate/<first 8 of head>/summary.txt (this checkout) holds "Checkout: clean",
    "GATE: pass on <head>" and one "<name> exit=0" line per gate check; its "passed alone" lines are printed;
  - only when that head summary file is missing (one that exists but did not pass always refuses): the nearest commit on
    "git rev-list --first-parent <head>" above the merge base with origin/main whose own summary passes the same test
    is the gated ancestor, and every commit after it is a non-merge commit changing only CHANGELOG.md, README.md,
    extension/README.md or extension/src/tests/*Docs.test.ts; the command prints the ancestor and those commits;
  - every workflow run, check run and commit status of that head passed (a check run or commit status of a hosted review, named ${NON_GATING_CHECK_NAMES.join(' or ')}, is listed, never gating);
  - every workflow of this checkout's .github/workflows that triggers on pull_request without a paths or paths-ignore filter has a successful run on that head (a run skipped as a whole does not count).
Then it fast-forwards the local main to origin/main.
A PR that is already merged resumes at the local main step, so rerunning after exit 3 or 4 is safe.

Prerequisites: the pinned Node, gh signed in as the repository's account (GH_TOKEN is used as given, accounts are never switched), git, and the exact-HEAD gate run in this checkout on the PR head.

Options:
  --dry-run   check everything, print "would merge <pr> at <head>", change nothing
  --help      print this text

Example:
  node extension/scripts/merge-pr.mjs 173

Exit codes:
  0   merged (or already merged) and local main equals origin/main
  1   refused before any merge call
  2   gh pr merge failed and the PR is still open
  3   merged, but local main does not equal origin/main (the last line names the command)
  4   merge outcome unknown: check "gh pr view <pr> --json state,headRefOid,mergeCommit" before retrying
  64  usage error

Error codes:
  E_USAGE E_GH E_PR_STATE E_GATE_MISSING E_GATE_UNREADABLE E_GATE_SUMMARY_OLD E_GATE_NOT_PASSED
  E_CHECKOUT_HEAD E_CHECKS_PENDING E_CHECKS_FAILED E_CHECKS_NONE E_CHECKS_MISSING E_WORKFLOWS_UNREADABLE
  E_MERGE_FAILED E_MERGE_UNKNOWN E_MERGED_OTHER_HEAD E_LOCAL_MAIN E_INTERNAL`

/**
 * @typedef {{ status: number, stdout: string, stderr: string }} CommandResult
 * @typedef {(command: string, args: string[]) => Promise<CommandResult>} CommandRunner
 */

/**
 * Builds the production command runner: runs `gh` or `git` with an argument array (no shell) in the repository, never rejecting.
 *
 * Why: every external call of {@link runMergePr} goes through one seam so tests run with no network and no real refs.
 * Called by {@link main} when no runner is injected.
 *
 * @param {string} cwd - The directory the commands run in (the repository root).
 * @param {NodeJS.ProcessEnv} environment - The caller's environment, passed through unchanged (`GH_TOKEN` as given).
 * @param {number} [timeoutMs] - Time limit of one call; a call over it is killed and reported as status 127. `git` also runs with `GIT_TERMINAL_PROMPT=0`.
 * @returns {CommandRunner} A runner resolving to `{ status, stdout, stderr }`; a missing program is status 127.
 * @example
 * const run = createCommandRunner('/work/codebook', process.env)
 * await run('git', ['rev-parse', 'main']) // => { status: 0, stdout: '…\n', stderr: '' }
 */
export function createCommandRunner(
  cwd,
  environment,
  timeoutMs = COMMAND_TIMEOUT_MS,
) {
  return (command, args) =>
    new Promise((resolveResult) => {
      execFile(
        command,
        args,
        {
          cwd,
          // A fetch or pull must fail instead of waiting on a credential prompt after the merge.
          env:
            command === 'git'
              ? { ...environment, GIT_TERMINAL_PROMPT: '0' }
              : environment,
          maxBuffer: COMMAND_OUTPUT_LIMIT_BYTES,
          timeout: timeoutMs,
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolveResult({ status: 0, stdout, stderr })
            return
          }
          // A numeric code is the program's exit status; anything else (ENOENT, killed) is a failure to run.
          const status = typeof error.code === 'number' ? error.code : 127
          resolveResult({
            status,
            stdout: stdout ?? '',
            stderr: stderr || error.message,
          })
        },
      )
    })
}

/**
 * The first non-empty line of a child's stderr, with secrets redacted.
 * @param {string} stderr - Raw stderr of a child.
 * @param {NodeJS.ProcessEnv} environment - Secret values to hide.
 * @returns {string} One redacted line (`no output` when empty).
 * @example firstStderrLine('\nHTTP 401\nmore', {}) // => 'HTTP 401'
 */
function firstStderrLine(stderr, environment) {
  const line = stderr.split('\n').find((text) => text.trim() !== '')
  return redactSecrets(line?.trim() ?? 'no output', environment)
}

/**
 * Runs a `gh` call of the read-only steps 1 to 3 and returns its stdout; any failure is `E_GH` (exit 1, nothing changed).
 * @param {CommandRunner} run - The command runner.
 * @param {string[]} args - Arguments after `gh`.
 * @param {NodeJS.ProcessEnv} environment - Secret values to hide.
 * @returns {Promise<string>} The stdout.
 * @throws {CommandRefusal} `E_GH` when `gh` exits nonzero.
 * @example await runGhOrRefuse(run, ['pr', 'view', '173', '--json', 'state'], {})
 */
async function runGhOrRefuse(run, args, environment) {
  const result = await run('gh', args)
  if (result.status !== 0) {
    throw new CommandRefusal(
      'E_GH',
      `gh ${args.slice(0, 2).join(' ')} failed: ${firstStderrLine(result.stderr, environment)}`,
      { fix: 'gh auth status' },
    )
  }
  return result.stdout
}

/**
 * Parses JSON from `gh`, naming the call in the refusal when it is not JSON.
 * @param {string} text - Raw stdout.
 * @param {string} what - Short name of the call, for the refusal.
 * @returns {any} The parsed value.
 * @throws {CommandRefusal} `E_GH` when the text is not JSON.
 * @example parseGhJson('{"a":1}', 'gh pr view') // => { a: 1 }
 */
function parseGhJson(text, what) {
  try {
    return JSON.parse(text)
  } catch {
    throw new CommandRefusal('E_GH', `${what} printed no JSON`, {
      fix: 'gh auth status',
    })
  }
}

/**
 * Reads the PR (step 1): refuses a draft, a base other than `main` and a closed PR.
 *
 * Why: the head read here is the one the gate summary, the CI and the merge call are all bound to.
 * Called by {@link runMergePr}.
 *
 * @param {CommandRunner} run - The command runner.
 * @param {string} pr - PR number (digits).
 * @param {NodeJS.ProcessEnv} environment - Secret values to hide.
 * @returns {Promise<{ head: string, merged: boolean, mergeCommit: string | undefined }>} The head `headRefOid`, whether the PR is already merged and its merge commit when known.
 * @throws {CommandRefusal} `E_PR_STATE` for a closed or draft PR or another base; `E_GH` when `gh` fails.
 * @example await readPr(run, '173', {}) // => { head: '9f2c…', merged: false, mergeCommit: undefined }
 */
export async function readPr(run, pr, environment) {
  const stdout = await runGhOrRefuse(
    run,
    [
      'pr',
      'view',
      pr,
      '--json',
      'headRefOid,state,isDraft,baseRefName,mergeCommit',
    ],
    environment,
  )
  const view = parseGhJson(stdout, 'gh pr view')
  const refuseState = (sentence) =>
    new CommandRefusal('E_PR_STATE', `PR ${pr} ${sentence}`, {
      fix: `gh pr view ${pr}`,
    })
  if (view.baseRefName !== BASE_BRANCH)
    throw refuseState(`targets ${String(view.baseRefName)}, not ${BASE_BRANCH}`)
  if (view.state === 'MERGED')
    return {
      head: view.headRefOid,
      merged: true,
      mergeCommit: view.mergeCommit?.oid ?? undefined,
    }
  if (view.state !== 'OPEN')
    throw refuseState(`is ${String(view.state)}, not open`)
  if (view.isDraft === true) throw refuseState('is a draft')
  return { head: view.headRefOid, merged: false, mergeCommit: undefined }
}

/**
 * Requires the exact-HEAD gate's summary for this head (step 2): a clean checkout, `GATE: pass on <head>` and one `<name> exit=0` line per {@link GATE_CHECKS} entry.
 *
 * Why: nothing else checks that the gate passed on the commit about to be merged; an `--allow-dirty` trial run writes the same folder, hence the `Checkout:` line.
 * Called by {@link runMergePr} with the repository root of this script.
 *
 * @param {string} head - The full head sha from {@link readPr}.
 * @param {string} repositoryRoot - Repository root holding `artifacts/gate/`.
 * @param {(path: string) => Promise<string>} readText - Reads a UTF-8 file (injected).
 * @param {(line: string) => void} print - Gets each `passed alone` line of a summary that qualifies: a test file that failed beside all the others, for the time report on the pull request.
 * @returns {Promise<void>} Resolves when the summary qualifies.
 * @throws {CommandRefusal} `E_GATE_MISSING` (the file does not exist), `E_GATE_UNREADABLE` (it exists but cannot be read), `E_GATE_SUMMARY_OLD` (no `Checkout:` line) or `E_GATE_NOT_PASSED`; each ends with the gate command as its fix.
 * @example await checkGateSummary('9f2c…', '/work/codebook', readText, console.log)
 */
export async function checkGateSummary(head, repositoryRoot, readText, print) {
  const summaryPath = join(
    repositoryRoot,
    'artifacts',
    'gate',
    head.slice(0, 8),
    'summary.txt',
  )
  let text
  try {
    text = await readText(summaryPath)
  } catch (error) {
    // Only a file that does not exist counts as missing; any other read failure must never let the fallback skip an existing summary.
    if (error?.code !== 'ENOENT')
      throw new CommandRefusal(
        'E_GATE_UNREADABLE',
        `gate summary at ${summaryPath} exists but cannot be read (${error?.code ?? String(error?.message ?? error)})`,
        { fix: GATE_COMMAND },
      )
    throw new CommandRefusal(
      'E_GATE_MISSING',
      `no gate summary at ${summaryPath}`,
      { fix: GATE_COMMAND },
    )
  }
  const lines = text.split(/\r?\n/)
  const foundLines = lines.filter(
    (line) => line.startsWith('Checkout:') || line.startsWith('GATE:'),
  )
  // A summary written by a gate older than this cycle has no Checkout line at all.
  if (!lines.some((line) => line.startsWith('Checkout:')))
    throw new CommandRefusal(
      'E_GATE_SUMMARY_OLD',
      `${summaryPath} has no "Checkout:" line (written by an older gate)`,
      {
        fix: GATE_COMMAND,
        details: foundLines.map((line) => `found: ${line}`),
      },
    )
  const problems = []
  if (!lines.includes('Checkout: clean'))
    problems.push('the line "Checkout: clean" is missing')
  if (!lines.includes(`GATE: pass on ${head}`))
    problems.push(`the line "GATE: pass on ${head}" is missing`)
  for (const check of GATE_CHECKS) {
    // The gate prints `<name> exit=<code> seconds=<n>`; only exit=0 passes.
    if (!lines.some((line) => line.startsWith(`${check.name} exit=0 `)))
      problems.push(`no passing line for check ${check.name}`)
  }
  if (problems.length > 0)
    throw new CommandRefusal(
      'E_GATE_NOT_PASSED',
      `${summaryPath} does not prove a passing gate on ${head}`,
      {
        fix: GATE_COMMAND,
        details: [...problems, ...foundLines.map((line) => `found: ${line}`)],
      },
    )
  for (const line of lines) if (line.includes(' passed alone: ')) print(line)
}

/** Paths a commit after a gated ancestor may change, besides the docs tests matched by {@link isDocsOnlyPath}. */
const DOCS_ONLY_PATHS = ['CHANGELOG.md', 'README.md', 'extension/README.md']

/**
 * Whether a changed path is one a docs-only commit may touch.
 * @param {string} path - Repository-relative path from `git diff-tree -z`, compared exactly (no trimming: `README.md ` is another file).
 * @returns {boolean} `true` for the three documentation files and `extension/src/tests/<name>Docs.test.ts`.
 * @example isDocsOnlyPath('extension/src/tests/readmeDocs.test.ts') // => true
 */
function isDocsOnlyPath(path) {
  return (
    DOCS_ONLY_PATHS.includes(path) ||
    /^extension\/src\/tests\/[^/]*Docs\.test\.ts$/.test(path)
  )
}

/**
 * Requires a passing gate for the head, or, when the head has no summary file at all, for a gated ancestor followed only by docs commits.
 *
 * Why: a documentation-only commit after the exact-HEAD gate changes nothing the gate checks, so re-running the whole gate for it wastes time; a summary that exists but failed never falls back.
 * Called by {@link runMergePr} instead of calling {@link checkGateSummary} directly.
 *
 * @param {CommandRunner} run - The command runner (`git` calls for the walk).
 * @param {string} head - The full PR head.
 * @param {string} repositoryRoot - Repository root holding `artifacts/gate/`.
 * @param {(path: string) => Promise<string>} readText - Reads a UTF-8 file (injected).
 * @param {(line: string) => void} print - Gets the `passed alone` lines of the summary that qualifies.
 * @returns {Promise<{ ancestor: string, docsCommits: string[] } | undefined>} `undefined` when the head's own summary qualifies; otherwise the gated ancestor and the docs-only commits after it (oldest first, the head last).
 * @throws {CommandRefusal} Whatever {@link checkGateSummary} throws for an existing summary, including `E_GATE_UNREADABLE` for the head or an ancestor met during the walk; `E_GATE_MISSING` when the walk fails, does not start at the head, no gated ancestor exists or a commit after it is a merge or changes another path (the message names the first one).
 * @example await checkGateOrDocsAncestor(run, '9f2c…', '/work/codebook', readText, console.log) // => { ancestor: '4b1c…', docsCommits: ['7d0e…'] }
 */
export async function checkGateOrDocsAncestor(
  run,
  head,
  repositoryRoot,
  readText,
  print,
) {
  try {
    await checkGateSummary(head, repositoryRoot, readText, print)
    return undefined
  } catch (error) {
    // Only a missing summary file may fall back; a present summary that failed refuses as before.
    if (!(error instanceof CommandRefusal) || error.code !== 'E_GATE_MISSING')
      throw error
    const refuse = (reason) =>
      new CommandRefusal('E_GATE_MISSING', `${error.reason}; ${reason}`, {
        fix: GATE_COMMAND,
      })
    const base = await run('git', ['merge-base', `origin/${BASE_BRANCH}`, head])
    if (base.status !== 0 || base.stdout.trim() === '') throw error
    const walk = await run('git', [
      'rev-list',
      '--first-parent',
      '--parents',
      `${base.stdout.trim()}..${head}`,
    ])
    // A failed walk cannot show what lies between the head and an ancestor.
    if (walk.status !== 0) throw error
    // Newest first, the head included; each line is `<sha> <parent>…`.
    const chain = walk.stdout
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const [sha, ...parents] = line.trim().split(/\s+/)
        return { sha, parents }
      })
    // The walk must start at the head itself, else its commits are not the head's history.
    if (chain[0]?.sha !== head) throw error
    let ancestorIndex = -1
    // The head itself has no summary, so the search starts below it.
    for (let index = 1; index < chain.length; index += 1) {
      try {
        await checkGateSummary(
          chain[index].sha,
          repositoryRoot,
          readText,
          print,
        )
        ancestorIndex = index
        break
      } catch (summaryError) {
        // A summary that exists but cannot be read stops the walk; skipping it could hide a gate result.
        if (
          !(summaryError instanceof CommandRefusal) ||
          summaryError.code === 'E_GATE_UNREADABLE'
        )
          throw summaryError
        // A commit whose summary is missing or did not pass is never the ancestor; keep walking down.
      }
    }
    if (ancestorIndex === -1)
      throw refuse(
        'the docs-only ancestor fallback found no gated first-parent ancestor',
      )
    const ancestor = chain[ancestorIndex].sha
    // Commits after the ancestor, oldest first.
    const after = chain.slice(0, ancestorIndex).reverse()
    for (const commit of after) {
      if (commit.parents.length !== 1)
        throw refuse(
          `commit ${commit.sha.slice(0, 8)} after the gated ancestor ${ancestor.slice(0, 8)} is a merge commit`,
        )
      const diff = await run('git', [
        'diff-tree',
        '-z',
        '--no-commit-id',
        '--name-only',
        '-r',
        '--no-renames',
        commit.sha,
      ])
      if (diff.status !== 0)
        throw refuse(
          `cannot list the paths of commit ${commit.sha.slice(0, 8)}`,
        )
      // NUL-separated and unquoted; only the empty tail after the last NUL is dropped, so names with spaces stay exact.
      const paths = diff.stdout.split('\0')
      if (paths.at(-1) === '') paths.pop()
      const offending = paths.find((path) => !isDocsOnlyPath(path))
      if (offending !== undefined)
        throw refuse(
          `commit ${commit.sha.slice(0, 8)} after the gated ancestor ${ancestor.slice(0, 8)} changes ${offending}, which is not a documentation path`,
        )
    }
    return { ancestor, docsCommits: after.map((commit) => commit.sha) }
  }
}

/**
 * Reads every page of a paginated `gh api` call (`--paginate --slurp`) and returns the pages as an array.
 * @param {CommandRunner} run - The command runner.
 * @param {string} endpoint - API path, with its query when it has one.
 * @param {NodeJS.ProcessEnv} environment - Secret values to hide.
 * @returns {Promise<any[]>} The page objects (a lone object is wrapped).
 * @throws {CommandRefusal} `E_GH` when `gh` fails or prints no JSON.
 * @example await readPages(run, 'repos/laststance/codebook/commits/9f2c/status', {})
 */
async function readPages(run, endpoint, environment) {
  const stdout = await runGhOrRefuse(
    run,
    ['api', endpoint, '--paginate', '--slurp'],
    environment,
  )
  const pages = parseGhJson(stdout, `gh api ${endpoint}`)
  return Array.isArray(pages) ? pages : [pages]
}

/**
 * Sorts a finished-or-not unit of CI into `pass`, `pending` or `fail`.
 * @param {string} status - `completed`, `queued`, `in_progress`, …
 * @param {string | null | undefined} conclusion - `success`, `failure`, … or empty while running.
 * @returns {'pass' | 'pending' | 'fail'} The class: only a completed unit can pass or fail.
 * @example classifyRun('completed', 'skipped') // => 'pass'
 */
function classifyRun(status, conclusion) {
  if (status !== 'completed') return 'pending'
  return PASSING_CONCLUSIONS.includes(conclusion) ? 'pass' : 'fail'
}

/**
 * @typedef {{
 *   repositoryRoot: string,
 *   listDirectory: (path: string) => Promise<string[]>,
 *   readText: (path: string) => Promise<string>,
 * }} WorkflowSource
 */

/**
 * Tells whether one workflow file runs on every pull request, from the subset of YAML the repository's workflows use.
 *
 * Why: a required workflow that never started for the head must block the merge; only a workflow with a `pull_request` trigger and no `paths` or `paths-ignore` filter is guaranteed to start.
 * Called by {@link readExpectedWorkflows} for each workflow file.
 *
 * @param {string} text - The workflow file.
 * @returns {boolean} `true` when `on:` has an unfiltered `pull_request` trigger; `false` when it has none or a filtered one.
 * @throws {Error} When the `on:` block cannot be classified (no `on:`, an inline mapping, a tab indent).
 * @example runsOnEveryPullRequest('on:\n  pull_request:\n    branches: [main]\n') // => true
 */
export function runsOnEveryPullRequest(text) {
  const lines = text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
  if (lines.some((line) => /^ *\t/.test(line))) throw new Error('a tab indent')
  const indentOf = (line) => line.length - line.trimStart().length
  const stripComment = (value) => value.replace(/\s+#.*$/, '').trim()
  const onPattern = /^["']?on["']?:/
  const onIndex = lines.findIndex((line) => onPattern.test(line))
  if (onIndex === -1) throw new Error('no top-level "on:"')
  const inline = stripComment(lines[onIndex].replace(onPattern, ''))
  if (inline !== '') {
    if (inline.startsWith('{')) throw new Error('an inline "on:" mapping')
    // `on: pull_request` or `on: [push, pull_request]` name events only, so no filter can exist.
    return inline.split(/[\s,[\]]+/).includes('pull_request')
  }
  const block = []
  for (const line of lines.slice(onIndex + 1)) {
    if (indentOf(line) === 0) break
    block.push(line)
  }
  if (block.length === 0) throw new Error('an empty "on:" block')
  // `on:` as a list of event names.
  if (block[0].trim().startsWith('- '))
    return block.some(
      (line) => stripComment(line.trim().slice(2)) === 'pull_request',
    )
  const eventIndent = indentOf(block[0])
  const triggerIndex = block.findIndex(
    (line) =>
      indentOf(line) === eventIndent && line.trim().startsWith('pull_request:'),
  )
  if (triggerIndex === -1) return false
  const trigger = block[triggerIndex].trim().slice('pull_request:'.length)
  if (stripComment(trigger) !== '')
    throw new Error('an inline "pull_request:" value')
  const children = []
  for (const line of block.slice(triggerIndex + 1)) {
    if (indentOf(line) <= eventIndent) break
    children.push(line)
  }
  // A filter is a direct child key of the trigger (the first child fixes the child indent).
  const childIndent = children.length > 0 ? indentOf(children[0]) : 0
  return !children.some(
    (line) =>
      indentOf(line) === childIndent &&
      /^(paths|paths-ignore):/.test(line.trim()),
  )
}

/**
 * Lists the workflow files of this checkout that must have a run on every PR head.
 *
 * Why: the repository has no branch protection, so the merge command derives the required workflow set from the checkout the gate ran in (D18) and fails closed when it cannot.
 * Called by {@link checkChecks}.
 *
 * @param {WorkflowSource} source - Repository root plus the injected directory lister and file reader.
 * @returns {Promise<string[]>} Expected run paths such as `.github/workflows/build.yml`, sorted by file name.
 * @throws {CommandRefusal} `E_WORKFLOWS_UNREADABLE` when the folder cannot be read, holds no workflow or a file cannot be classified.
 * @example await readExpectedWorkflows(source) // => ['.github/workflows/build.yml']
 */
export async function readExpectedWorkflows(source) {
  const refuse = (reason) =>
    new CommandRefusal('E_WORKFLOWS_UNREADABLE', reason, {
      fix: `check ${WORKFLOW_DIRECTORY} in this checkout, then rerun this command`,
    })
  const directory = join(source.repositoryRoot, WORKFLOW_DIRECTORY)
  let names
  try {
    names = (await source.listDirectory(directory)).filter((name) =>
      /\.ya?ml$/.test(name),
    )
  } catch {
    throw refuse(`cannot read ${directory}`)
  }
  if (names.length === 0) throw refuse(`${directory} holds no workflow file`)
  const expected = []
  for (const name of [...names].sort()) {
    try {
      if (runsOnEveryPullRequest(await source.readText(join(directory, name))))
        expected.push(`${WORKFLOW_DIRECTORY}/${name}`)
    } catch (error) {
      throw refuse(
        `cannot classify ${WORKFLOW_DIRECTORY}/${name}: ${error.message}`,
      )
    }
  }
  return expected
}

/**
 * Requires the CI of the step-1 head to have passed (step 3), read from its workflow runs, check runs and commit statuses.
 *
 * Why: the repository has no branch protection, so "required CI" means every check the head triggered, except a hosted review's ({@link NON_GATING_CHECK_NAMES}), which no merge waits for; a workflow that is still starting has a run before it has check runs, so all three sources are read, for the head of step 1 and not whatever the PR points at later.
 * Called by {@link runMergePr}.
 *
 * @param {CommandRunner} run - The command runner.
 * @param {string} head - The full head sha.
 * @param {string} pr - PR number, named in the fix lines.
 * @param {NodeJS.ProcessEnv} environment - Secret values to hide.
 * @param {(line: string) => void} print - Where the `not gating:` lines of hosted reviews ({@link NON_GATING_CHECK_NAMES}) go.
 * @param {WorkflowSource} workflowSource - Where this checkout's workflow files are read (the expected set).
 * @returns {Promise<string>} A one-line summary of what passed; its counts leave hosted reviews out.
 * @throws {CommandRefusal} `E_CHECKS_FAILED`, `E_CHECKS_PENDING` or `E_CHECKS_NONE` (no workflow run, no check run, or only check runs of hosted reviews); `E_CHECKS_MISSING` when an expected workflow has no successful run on the head (none, or only skipped or neutral ones); `E_WORKFLOWS_UNREADABLE`; `E_GH` when `gh` fails.
 * @example await checkChecks(run, '9f2c…', '173', {}, console.log, workflowSource)
 */
export async function checkChecks(
  run,
  head,
  pr,
  environment,
  print,
  workflowSource,
) {
  const base = `repos/${REPOSITORY_SLUG}`
  const workflowPages = await readPages(
    run,
    `${base}/actions/runs?head_sha=${head}`,
    environment,
  )
  const checkRunPages = await readPages(
    run,
    `${base}/commits/${head}/check-runs`,
    environment,
  )
  const statusPages = await readPages(
    run,
    `${base}/commits/${head}/status`,
    environment,
  )
  const workflowRuns = workflowPages.flatMap((page) => page.workflow_runs ?? [])
  const checkRuns = checkRunPages.flatMap((page) => page.check_runs ?? [])
  // An empty statuses list is ignored: the combined state reads pending when no status exists.
  const statuses = statusPages.flatMap((page) => page.statuses ?? [])

  /** @type {{ label: string, verdict: 'pass' | 'pending' | 'fail' }[]} */
  const units = []
  for (const workflowRun of workflowRuns)
    units.push({
      label: `workflow ${workflowRun.name}: ${workflowRun.status}/${workflowRun.conclusion ?? 'none'}`,
      verdict: classifyRun(workflowRun.status, workflowRun.conclusion),
    })
  const gatingCheckRuns = []
  for (const checkRun of checkRuns) {
    const label = `check ${checkRun.name}: ${checkRun.status}/${checkRun.conclusion ?? 'none'}`
    // A hosted review's check run is only listed: it never fails, holds or counts toward the merge.
    if (NON_GATING_CHECK_NAMES.includes(checkRun.name)) {
      print(`not gating: ${label}`)
      continue
    }
    gatingCheckRuns.push(checkRun)
    units.push({
      label,
      verdict: classifyRun(checkRun.status, checkRun.conclusion),
    })
  }
  const gatingStatuses = []
  for (const status of statuses) {
    const label = `status ${status.context}: ${status.state}`
    // A hosted review's commit status (Devin Review's `failure` for a skipped large diff) is only listed, like its check run.
    if (NON_GATING_CHECK_NAMES.includes(status.context)) {
      print(`not gating: ${label}`)
      continue
    }
    gatingStatuses.push(status)
    units.push({
      label,
      verdict:
        status.state === 'success'
          ? 'pass'
          : status.state === 'pending'
            ? 'pending'
            : 'fail',
    })
  }

  const failed = units.filter((unit) => unit.verdict === 'fail')
  const pending = units.filter((unit) => unit.verdict === 'pending')
  if (failed.length > 0)
    throw new CommandRefusal(
      'E_CHECKS_FAILED',
      `${failed.length} check(s) of ${head} failed`,
      {
        fix: `node extension/scripts/ci-failures.mjs ${pr}`,
        details: failed.map((unit) => unit.label),
      },
    )
  if (pending.length > 0)
    throw new CommandRefusal(
      'E_CHECKS_PENDING',
      `${pending.length} check(s) of ${head} are still running`,
      {
        fix: `gh pr checks ${pr} --watch, then rerun this command`,
        details: pending.map((unit) => unit.label),
      },
    )
  if (workflowRuns.length === 0 || gatingCheckRuns.length === 0)
    throw new CommandRefusal(
      'E_CHECKS_NONE',
      workflowRuns.length === 0
        ? `no workflow run exists for ${head}`
        : `no check run other than ${NON_GATING_CHECK_NAMES.join(' or ')} exists for ${head}`,
      { fix: `gh pr checks ${pr} --watch, then rerun this command` },
    )
  // Last: a workflow that never started, or whose whole run was skipped, leaves nothing failed or pending, so each expected workflow needs a run that succeeded.
  const expectedPaths = await readExpectedWorkflows(workflowSource)
  const unprovenWorkflows = expectedPaths.flatMap((path) => {
    const runs = workflowRuns.filter((workflowRun) => workflowRun.path === path)
    if (runs.some((workflowRun) => workflowRun.conclusion === 'success'))
      return []
    // Failed and pending runs refused above, so a run left here concluded skipped or neutral and ran no required job.
    return [
      runs.length === 0
        ? `missing: ${path}`
        : `no successful run: ${path} (${runs.map((workflowRun) => workflowRun.conclusion).join(', ')})`,
    ]
  })
  if (unprovenWorkflows.length > 0)
    throw new CommandRefusal(
      'E_CHECKS_MISSING',
      `${unprovenWorkflows.length} expected workflow(s) have no successful run on ${head}`,
      {
        fix: `check that each workflow is enabled and triggered (gh workflow list, gh pr checks ${pr}), or rerun it, then rerun this command`,
        details: unprovenWorkflows,
      },
    )
  return `checks pass at ${head} (${workflowRuns.length} workflow runs, ${gatingCheckRuns.length} check runs, ${gatingStatuses.length} statuses)`
}

/**
 * Reads state and head of the PR after the merge call.
 * @param {CommandRunner} run - The command runner.
 * @param {string} pr - PR number.
 * @returns {Promise<{ state: string, headRefOid: string } | undefined>} The answer, or `undefined` when `gh` failed or printed no JSON.
 * @example await rereadPr(run, '173') // => { state: 'MERGED', headRefOid: '9f2c…' }
 */
async function rereadPr(run, pr) {
  const result = await run('gh', [
    'pr',
    'view',
    pr,
    '--json',
    'state,headRefOid',
  ])
  if (result.status !== 0) return undefined
  try {
    return JSON.parse(result.stdout)
  } catch {
    return undefined
  }
}

/**
 * Merges the PR (step 4) with `--match-head-commit` and confirms it is `MERGED` at the step-1 head, after a failed call as well as after an exit 0.
 *
 * Why: a failed `gh pr merge` can still have merged (a lost response), and a moved head must never be reported as this script's merge.
 * Called by {@link runMergePr} after the gate summary and the CI qualify.
 *
 * @param {CommandRunner} run - The command runner.
 * @param {string} pr - PR number.
 * @param {string} head - The step-1 head.
 * @param {NodeJS.ProcessEnv} environment - Secret values to hide.
 * @returns {Promise<void>} Resolves when the PR reads `MERGED` at `head`.
 * @throws {CommandRefusal} `E_MERGE_FAILED` (exit 2, still open), `E_MERGE_UNKNOWN` (exit 4, the re-check failed or an exit 0 did not read merged) or `E_MERGED_OTHER_HEAD` (exit 4).
 * @example await mergeAndConfirm(run, '173', '9f2c…', {})
 */
export async function mergeAndConfirm(run, pr, head, environment) {
  const merge = await run('gh', [
    'pr',
    'merge',
    pr,
    '--squash',
    '--match-head-commit',
    head,
  ])
  const after = await rereadPr(run, pr)
  const auditFix = `gh pr view ${pr} --json state,headRefOid,mergeCommit`
  if (after === undefined)
    throw new CommandRefusal(
      'E_MERGE_UNKNOWN',
      `could not read PR ${pr} after the merge call (exit ${merge.status})`,
      {
        fix: `gh pr view ${pr} --json state,mergeCommit, then rerun merge-pr`,
        exitCode: EXIT.UNKNOWN,
      },
    )
  if (after.state === 'MERGED' && after.headRefOid !== head)
    throw new CommandRefusal(
      'E_MERGED_OTHER_HEAD',
      `PR ${pr} is MERGED at ${after.headRefOid}, not at ${head}`,
      { fix: `audit ${auditFix}`, exitCode: EXIT.UNKNOWN },
    )
  if (after.state === 'MERGED') return
  if (merge.status !== 0)
    throw new CommandRefusal(
      'E_MERGE_FAILED',
      `gh pr merge failed and PR ${pr} ${after.state === 'OPEN' ? 'is still OPEN' : `reads ${after.state}`}: ${firstStderrLine(merge.stderr, environment)}`,
      { fix: `gh pr view ${pr}`, exitCode: EXIT.FAILED },
    )
  // Exit 0 but not merged: the repository uses no merge queue, so this is unexplained.
  throw new CommandRefusal(
    'E_MERGE_UNKNOWN',
    `gh pr merge exited 0 but PR ${pr} reads ${after.state}`,
    { fix: `audit ${auditFix}`, exitCode: EXIT.UNKNOWN },
  )
}

/**
 * Brings the local `main` to `origin/main` (step 6) and verifies they are equal.
 *
 * Why: the local `main` never moved before, so later diffs against it listed months of files; the merge is complete either way, so a failure here is exit 3 with the command to run.
 * Called by {@link runMergePr} after the merge is confirmed (or found already done).
 *
 * @param {CommandRunner} run - The command runner.
 * @param {NodeJS.ProcessEnv} environment - Secret values to hide.
 * @returns {Promise<string>} The sha both `main` and `origin/main` are at.
 * @throws {CommandRefusal} `E_LOCAL_MAIN` (exit 3) when Git refuses or the two refs differ afterwards.
 * @example await syncLocalMain(run, {}) // => '4b1c…'
 */
export async function syncLocalMain(run, environment) {
  const branch = (await run('git', ['branch', '--show-current'])).stdout.trim()
  // On main a fetch into main is refused by Git, so pull; elsewhere fetch updates main without checking it out.
  const updateArgs =
    branch === BASE_BRANCH
      ? ['pull', '--ff-only', 'origin', BASE_BRANCH]
      : ['fetch', 'origin', `${BASE_BRANCH}:${BASE_BRANCH}`]
  const command = `git ${updateArgs.join(' ')}`
  const refuse = (reason, details) =>
    new CommandRefusal('E_LOCAL_MAIN', reason, {
      fix: command,
      exitCode: EXIT.FOLLOW_UP,
      details: [
        ...details,
        'local main not updated; fix the cause, then run the command above',
      ],
    })
  const update = await run('git', updateArgs)
  if (update.status !== 0)
    throw refuse(`${command} failed`, [
      redactSecrets(update.stderr.trim(), environment),
    ])
  const fetch = await run('git', ['fetch', 'origin', BASE_BRANCH])
  if (fetch.status !== 0)
    throw refuse('git fetch origin main failed', [
      redactSecrets(fetch.stderr.trim(), environment),
    ])
  const local = (await run('git', ['rev-parse', BASE_BRANCH])).stdout.trim()
  const remote = (
    await run('git', ['rev-parse', `origin/${BASE_BRANCH}`])
  ).stdout.trim()
  if (local === '' || local !== remote)
    throw refuse(
      `local main (${local}) differs from origin/main (${remote})`,
      [],
    )
  return local
}

/**
 * Refuses unless this checkout sits at the PR head, before CI is judged against its workflow files.
 *
 * Why: the expected workflow set and the gate summary are read from this checkout (D18); on another branch a workflow the PR adds would never be required.
 * Called by {@link runMergePr} for an open PR, before {@link checkChecks}.
 *
 * @param {CommandRunner} run - The command runner.
 * @param {string} head - The PR head read in step 1.
 * @param {NodeJS.ProcessEnv} environment - Its values are redacted from the relayed error line.
 * @throws {CommandRefusal} `E_CHECKOUT_HEAD` when HEAD cannot be read or names another commit.
 * @example await checkCheckoutHead(run, '9f2c…', process.env) // resolves when `git rev-parse HEAD` prints the same sha
 */
export async function checkCheckoutHead(run, head, environment) {
  const result = await run('git', ['rev-parse', 'HEAD'])
  const checkoutHead = result.status === 0 ? result.stdout.trim() : ''
  if (checkoutHead !== head)
    throw new CommandRefusal(
      'E_CHECKOUT_HEAD',
      checkoutHead === ''
        ? `cannot read this checkout's HEAD: ${firstStderrLine(result.stderr, environment)}`
        : `this checkout is at ${checkoutHead}, the PR head is ${head}`,
      {
        fix: 'check out the PR head in this checkout, run pnpm --dir extension gate there, then rerun this command',
      },
    )
}

/**
 * Merges one PR end to end: the seven steps of Implementation 3.
 *
 * Why: this is the whole command, separated from argument parsing so tests drive it with an injected runner and summary reader.
 * Called by {@link main}.
 *
 * @param {{ pr: string, dryRun: boolean }} options - The PR number (digits) and whether to stop before the merge.
 * @param {{
 *   run: CommandRunner,
 *   readText: (path: string) => Promise<string>,
 *   listDirectory?: (path: string) => Promise<string[]>,
 *   repositoryRoot: string,
 *   print: (line: string) => void,
 *   environment: NodeJS.ProcessEnv,
 *   progress: import('./utils/commandContract.mjs').CommandProgress,
 * }} dependencies - The seams: command runner, file reader, repository root, stdout writer, environment, stage tracker.
 * @returns {Promise<number>} The exit code (0 on success).
 * @throws {CommandRefusal} Any refusal listed in `--help`.
 * @example await runMergePr({ pr: '173', dryRun: false }, dependencies) // => 0
 */
export async function runMergePr({ pr, dryRun }, dependencies) {
  const { run, readText, repositoryRoot, print, environment, progress } =
    dependencies
  const listDirectory = dependencies.listDirectory ?? ((path) => readdir(path))
  progress.enter('read the PR')
  const prState = await readPr(run, pr, environment)
  progress.enter('check the gate summary')
  const docsFallback = await checkGateOrDocsAncestor(
    run,
    prState.head,
    repositoryRoot,
    readText,
    print,
  )
  if (docsFallback !== undefined)
    print(
      `no gate summary for ${prState.head.slice(0, 8)}; gated ancestor ${docsFallback.ancestor.slice(0, 8)} plus docs-only commits ${docsFallback.docsCommits.map((sha) => sha.slice(0, 8)).join(', ')}`,
    )
  let mergeCommit = prState.mergeCommit
  if (prState.merged) {
    // A rerun after exit 3 or 4: the merge is done, resume at the local sync.
    print(`already merged at ${mergeCommit ?? 'an unknown commit'}`)
  } else {
    progress.enter('check the checkout head')
    await checkCheckoutHead(run, prState.head, environment)
    progress.enter('check CI')
    print(
      await checkChecks(run, prState.head, pr, environment, print, {
        repositoryRoot,
        listDirectory,
        readText,
      }),
    )
  }
  if (dryRun) {
    if (!prState.merged) print(`would merge ${pr} at ${prState.head}`)
    return EXIT.DONE
  }
  if (!prState.merged) {
    progress.enter('merge', { sideEffect: true })
    await mergeAndConfirm(run, pr, prState.head, environment)
    progress.enter('read the merge commit')
    const result = await run('gh', [
      'pr',
      'view',
      pr,
      '--json',
      'mergeCommit',
      '-q',
      '.mergeCommit.oid',
    ])
    if (result.status === 0 && result.stdout.trim() !== '')
      mergeCommit = result.stdout.trim()
    else
      print(
        `merged; merge commit unknown (${firstStderrLine(result.stderr, environment)})`,
      )
  }
  progress.enter('sync the local main', { sideEffect: true })
  const localMain = await syncLocalMain(run, environment)
  print(`merge commit ${mergeCommit ?? 'unknown'}`)
  print(`local main ${localMain}`)
  return EXIT.DONE
}

/**
 * The command's entry: parses arguments, prints `--help`, and runs {@link runMergePr}.
 *
 * Why: it is what `node extension/scripts/merge-pr.mjs` calls through {@link runCommandLine}; tests call it with their own argv and seams.
 *
 * @param {import('./utils/commandContract.mjs').CommandProgress} progress - Stage tracker from {@link runCommandLine}.
 * @param {string[]} [argv] - Arguments after the script name.
 * @param {Partial<{ run: CommandRunner, readText: (path: string) => Promise<string>, listDirectory: (path: string) => Promise<string[]>, repositoryRoot: string, print: (line: string) => void, environment: NodeJS.ProcessEnv }>} [overrides] - Seams for tests.
 * @returns {Promise<number>} The exit code.
 * @throws {CommandRefusal} `E_USAGE` (exit 64) for a missing or non-digit PR number or an unknown option.
 * @example await main(new CommandProgress(), ['173', '--dry-run'], { run, readText })
 */
export async function main(
  progress,
  argv = process.argv.slice(2),
  overrides = {},
) {
  const environment = overrides.environment ?? process.env
  const print = overrides.print ?? ((line) => console.log(line))
  const usageFix = 'node extension/scripts/merge-pr.mjs --help'
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean' },
      },
    })
  } catch (error) {
    throw new CommandRefusal('E_USAGE', error.message, {
      fix: usageFix,
      exitCode: EXIT.USAGE,
    })
  }
  if (parsed.values.help === true) {
    print(HELP_TEXT)
    return EXIT.DONE
  }
  const [pr, ...extra] = parsed.positionals
  // Digits only: the number is placed in gh arguments and fix lines.
  if (pr === undefined || extra.length > 0 || !/^\d+$/.test(pr))
    throw new CommandRefusal(
      'E_USAGE',
      'expected exactly one PR number made of digits',
      { fix: usageFix, exitCode: EXIT.USAGE },
    )
  const repositoryRoot = overrides.repositoryRoot ?? SCRIPT_REPOSITORY_ROOT
  return runMergePr(
    { pr, dryRun: parsed.values['dry-run'] === true },
    {
      run: overrides.run ?? createCommandRunner(repositoryRoot, environment),
      readText: overrides.readText ?? ((path) => readFile(path, 'utf8')),
      listDirectory: overrides.listDirectory ?? ((path) => readdir(path)),
      repositoryRoot,
      print,
      environment,
      progress,
    },
  )
}

if (isRunAsScript(import.meta.url))
  process.exitCode = await runCommandLine(main)
