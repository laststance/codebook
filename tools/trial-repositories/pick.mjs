#!/usr/bin/env node
/**
 * Draws a public open-source repository at random for one development trial (owner, 2026-12-28).
 *
 * Why it exists: work on chosen projects shapes Codebook after them. A trial runs on code nobody picked, each
 * repository once, and the projects of the final acceptance stay unread until then (AGENTS.md, Development target).
 * Called by the driving agent before each trial, and again for a recheck, another editor or the next cycle.
 *
 *   node tools/trial-repositories/pick.mjs --language PHP --topic laravel --path '^artisan$' --path '^vite\.config\.' \
 *     --cycle 224 --use "a page's press answered by PHP, VS Code with Claude Code"
 *
 * --language, --topic   what GitHub's search filters by; one of them is required
 * --path                a regular expression that one file's path in the repository has to match; may be repeated
 * --files               how many files each --path has to match at least, 1 without it: a trial on a large repository
 * --package             a package that the repository's own package.json names, with the oldest version the trial can use
 *                       (`next>=13.5`): the kind that Codebook supports, so that no draw is used up on another one;
 *                       may be repeated
 * --cycle, --use        written into the ledger beside the draw
 * --dry-run             draws without writing the ledger
 *
 * It asks `gh api` for all that the filters find and takes a random one. Of more than GitHub lists (1,000), it takes
 * those created in a random month. It draws until one fits:
 * at least 200 stars, a license GitHub knows by name, pushed within three years, no fork, not archived, neither forbidden nor used.
 * Exit codes: 0 drawn, 1 nothing fitted within the tries, 2 wrong arguments, 3 GitHub could not be asked, or the
 * ledger could not be written.
 */
import { execFileSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const LEDGER = new URL('used.json', import.meta.url)
/** Stands while one draw writes the ledger, so that two draws at once keep both entries. */
const LEDGER_LOCK = new URL('used.json.lock', import.meta.url)
const LEDGER_LOCK_WAIT_MS = 10_000
const MINIMUM_STARS = 200
/** Months between a repository's last push and today that still count as kept up. */
const PUSHED_WITHIN_MONTHS = 36
const FIRST_YEAR = 2010
/** GitHub's search answers at most this many results, 100 a page. */
const SEARCH_LIMIT = 1000
const TRIES = 60
/** GitHub's word for a license text it does not know, such as an agreement of the owner's own: public code, but no open source. */
const UNKNOWN_LICENSE = 'NOASSERTION'
const SEARCH_PAUSE_MS = 2_100

/** A package and its oldest version, as `--package` takes them. */
const PACKAGE_FILTER = /^((?:@[\w.-]+\/)?[\w.-]+)>=(\d+)(?:\.(\d+))?$/

const { values: options } = parseArgs({
  options: {
    language: { type: 'string' },
    topic: { type: 'string' },
    path: { type: 'string', multiple: true, default: [] },
    files: { type: 'string', default: '1' },
    package: { type: 'string', multiple: true, default: [] },
    cycle: { type: 'string' },
    use: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
})
if (
  !(options.language || options.topic) ||
  !/^[1-9]\d{0,5}$/.test(options.files) ||
  !options.package.every((filter) => PACKAGE_FILTER.test(filter)) ||
  !(options['dry-run'] || (options.cycle && options.use))
) {
  console.error(
    'Usage: pick.mjs --language <language> [--topic <topic>] [--path <pattern> [--files <least number>]] [--package <name>>=<version>] --cycle <N> --use "<what is tried>" [--dry-run]',
  )
  process.exit(2)
}

/** Says what went wrong and ends the draw. */
function fail(message) {
  console.error(message)
  process.exit(3)
}

/** Asks GitHub; `undefined` for a repository that is gone, empty or blocked. Every other failure (no `gh`, signed out, no network, the rate limit) would meet each further draw too, so it ends this one. @example api('repos/vuejs/core').default_branch // => 'main' */
function api(path) {
  try {
    return JSON.parse(
      execFileSync('gh', ['api', path], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      }),
    )
  } catch (error) {
    const said = String(error.stderr ?? '').trim() || error.message
    if (/\(HTTP (?:404|409|451)\)/.test(said)) return undefined
    return fail(`GitHub could not be asked with gh: ${said}`)
  }
}

/** The first and the last day of a random month from {@link FIRST_YEAR} on. @example randomMonth() // => '2019-04-01..2019-04-30' */
function randomMonth() {
  const now = new Date()
  const months = (now.getUTCFullYear() - FIRST_YEAR) * 12 + now.getUTCMonth()
  const month = randomInt(months)
  const day = (offset, date) =>
    new Date(Date.UTC(FIRST_YEAR, month + offset, date))
      .toISOString()
      .slice(0, 10)
  return `${day(0, 1)}..${day(1, 0)}`
}

/** Everything the filters ask for, as GitHub's search reads it. */
const filters = (() => {
  const pushedAfter = new Date()
  pushedAfter.setUTCMonth(pushedAfter.getUTCMonth() - PUSHED_WITHIN_MONTHS)
  return [
    options.language && `language:"${options.language}"`,
    options.topic && `topic:${options.topic}`,
    `stars:>=${MINIMUM_STARS}`,
    'archived:false',
    'fork:false',
    `pushed:>=${pushedAfter.toISOString().slice(0, 10)}`,
  ].filter(Boolean)
})()

/** Asks GitHub's search for one result by its place. GitHub allows 30 searches a minute. */
async function search(terms, place) {
  await setTimeout(SEARCH_PAUSE_MS)
  return api(
    `search/repositories?per_page=1&page=${place}&q=${encodeURIComponent(terms.join(' '))}`,
  )
}

const total = (await search(filters, 1))?.total_count ?? 0

/** One random repository of those the filters find. @returns `undefined` when the random month has none. */
async function draw() {
  if (total <= SEARCH_LIMIT)
    return (await search(filters, randomInt(total) + 1))?.items?.[0]
  const terms = [...filters, `created:${randomMonth()}`]
  const found = Math.min(
    (await search(terms, 1))?.total_count ?? 0,
    SEARCH_LIMIT,
  )
  return found === 0
    ? undefined
    : (await search(terms, randomInt(found) + 1))?.items?.[0]
}

/** Whether each `--path` matches as many files of the repository as `--files` asks for, at any depth. Of a very large one GitHub lists only a part. */
function holdsPaths(name, revision) {
  if (options.path.length === 0) return true
  const tree = api(`repos/${name}/git/trees/${revision}?recursive=1`)?.tree
  // GitHub lists the folders as well.
  const paths = (tree ?? [])
    .filter((entry) => entry.type === 'blob')
    .map((entry) => entry.path)
  return options.path.every((path) => {
    const pattern = new RegExp(path)
    return (
      paths.filter((candidate) => pattern.test(candidate)).length >=
      Number(options.files)
    )
  })
}

/** Whether the repository's own package.json names each package of `--package` in that version or a later one. */
function holdsPackages(name, revision) {
  if (options.package.length === 0) return true
  const file = api(`repos/${name}/contents/package.json?ref=${revision}`)
  if (!file?.content) return false
  let manifest
  try {
    manifest = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'))
  } catch {
    return false
  }
  if (typeof manifest !== 'object' || manifest === null) return false
  return options.package.every((filter) => holdsPackage(manifest, filter))
}

/** Whether a package.json names one package late enough. A range counts by its first version; a tag such as `latest` or `canary` counts as new. */
function holdsPackage(manifest, filter) {
  const [, wanted, major, minor = '0'] = PACKAGE_FILTER.exec(filter)
  const declared =
    manifest.dependencies?.[wanted] ?? manifest.devDependencies?.[wanted]
  // `<13.5` names no version the project has reached.
  if (typeof declared !== 'string' || /^\s*</.test(declared)) return false
  const version = /(\d+)(?:\.(\d+))?/.exec(declared)
  if (!version) return true
  const [, ownMajor, ownMinor = '0'] = version
  return (
    Number(ownMajor) > Number(major) ||
    (Number(ownMajor) === Number(major) && Number(ownMinor) >= Number(minor))
  )
}

/** Reads the ledger and the names it closes, in lower case. */
function readLedger() {
  const ledger = JSON.parse(readFileSync(LEDGER, 'utf8'))
  const names = [
    ...ledger.forbidden,
    ...ledger.used.map(({ repository }) => repository),
  ]
  return { ledger, closed: new Set(names.map((name) => name.toLowerCase())) }
}

/** Writes a draw into the ledger as it stands now, since another draw may have written meanwhile. @returns `false` when that one took the same repository. */
async function enter(entry) {
  const giveUpAt = Date.now() + LEDGER_LOCK_WAIT_MS
  for (;;) {
    try {
      writeFileSync(LEDGER_LOCK, `${process.pid}\n`, { flag: 'wx' })
      break
    } catch (error) {
      if (error.code !== 'EEXIST' || Date.now() > giveUpAt)
        fail(
          `The draw is not in the ledger: ${error.message}. When no other draw runs, delete used.json.lock and draw again.`,
        )
      await setTimeout(50)
    }
  }
  try {
    const { ledger, closed } = readLedger()
    if (closed.has(entry.repository.toLowerCase())) return false
    ledger.used.push(entry)
    writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`)
    return true
  } finally {
    rmSync(LEDGER_LOCK, { force: true })
  }
}

const { closed } = readLedger()
if (total === 0) {
  console.error('GitHub finds no repository for these filters.')
  process.exit(1)
}
for (let attempt = 0; attempt < TRIES; attempt++) {
  const found = await draw()
  if (!found?.license || found.license.spdx_id === UNKNOWN_LICENSE) continue
  if (closed.has(found.full_name.toLowerCase())) continue
  const revision = api(
    `repos/${found.full_name}/commits/${encodeURIComponent(found.default_branch)}`,
  )?.sha
  if (!revision || !holdsPaths(found.full_name, revision)) continue
  if (!holdsPackages(found.full_name, revision)) continue
  const entry = {
    repository: found.full_name,
    revision,
    drawnAt: new Date().toISOString().slice(0, 10),
    cycle: options.cycle,
    use: options.use,
  }
  if (!options['dry-run'] && !(await enter(entry))) continue
  console.log(
    JSON.stringify(
      { ...entry, stars: found.stargazers_count, about: found.description },
      null,
      2,
    ),
  )
  process.exit(0)
}
console.error(
  `Nothing fitted in ${TRIES} draws. Leave out a --path or the --topic.`,
)
process.exit(1)
