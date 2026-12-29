#!/usr/bin/env node
/**
 * Keeps what a checkout needs but this public repository must not hold: local settings, notes of unfinished work, evidence.
 *
 *   node tools/private-files.mjs save [<group>…] [--replace]   at a pause or handoff, and before a checkout is deleted
 *   node tools/private-files.mjs restore [<group>…]            in a new clone; tools/setup.mjs restores settings and notes
 *
 * Groups: settings (editor and agent settings, local skills), notes (.gstack/tmp), evidence (artifacts/ of the cycles that the
 * rotation has not archived). They go into the release `checkout-files` of the private repository that also holds the rotated
 * artifacts; the two newest saves of a group stay there.
 * A save refuses when this checkout lacks files that the last save held, as a clone does that never restored them: restore
 * first, or say with --replace that they are no longer needed. Restore keeps every file that is there already.
 */
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const REPOSITORY =
  process.env.CODEBOOK_PRIVATE_REPOSITORY ?? 'ryota-murakami/codebook-artifacts'
const RELEASE = 'checkout-files'
// GitHub takes no larger asset.
const LARGEST_ASSET_BYTES = 2 * 1024 ** 3
const SAVES_KEPT = 2
// What installs again, and files that hold credentials by their purpose.
const NEVER_SAVED =
  /(^|\/)(node_modules|\.DS_Store|\.env(\.(?!example$).*)?|\.npmrc|\.netrc|.*\.connection\.json)$/
const GROUPS = {
  settings: {
    paths: [
      '.claude/settings.local.json',
      '.claude/skills',
      '.agents/skills',
      '.serena/project.yml',
      '.serena/project.local.yml',
      '.gstack/personas',
      '.gstack/explainers',
      '.gstack/qa-probes',
      'retros',
    ],
  },
  notes: {
    paths: ['.gstack/tmp'],
    // Links into ~/.cua, where the machines' credentials are.
    leaveOut: /^\.gstack\/tmp\/[^/]+\/cuahome$/,
  },
  evidence: {
    paths: ['artifacts'],
    // Written again by the gate, the package script, the QA build and the rotation.
    leaveOut:
      /^artifacts\/(gate|packages|qa\/codebook-[^/]+|\.rotate-tmp|ARCHIVED\.json)$/,
  },
}

const [mode, ...further] = process.argv.slice(2)
const isReplacing = further.includes('--replace')
const named = further.filter((name) => name !== '--replace')
const groups = named.length > 0 ? named : Object.keys(GROUPS)
if (
  !['save', 'restore'].includes(mode) ||
  !groups.every((name) => Object.hasOwn(GROUPS, name))
) {
  console.error(
    'Usage: node tools/private-files.mjs save|restore [settings] [notes] [evidence] [--replace]',
  )
  process.exit(2)
}

const run = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 1024 ** 3,
  })
/** Runs `gh release <command>` in the private repository. */
const release = (command, ...args) =>
  run('gh', ['release', command, ...args, '--repo', REPOSITORY])
// The main checkout owns these files; a worktree has none of them.
const gitFolder = run('git', [
  'rev-parse',
  '--path-format=absolute',
  '--git-common-dir',
]).trim()
if (basename(gitFolder) !== '.git') {
  console.error(`The checkout of ${gitFolder} cannot be told; nothing done`)
  process.exit(1)
}
const root = dirname(gitFolder)
const folder = mkdtempSync(join(tmpdir(), 'codebook-private-files-'))
try {
  // Checked before anything is packed: these files must never reach a public place.
  const isPrivate = run('gh', [
    'repo',
    'view',
    REPOSITORY,
    '--json',
    'isPrivate',
    '--jq',
    '.isPrivate',
  ]).trim()
  if (isPrivate !== 'true') throw new Error(`${REPOSITORY} is not private`)
  const isThere = release(
    'list',
    '--limit',
    '1000',
    '--json',
    'tagName',
    '--jq',
    '.[].tagName',
  )
    .split('\n')
    .includes(RELEASE)
  const assets = isThere
    ? release(
        'view',
        RELEASE,
        '--json',
        'assets',
        '--jq',
        '.assets[].name',
      ).split('\n')
    : []
  if (mode === 'restore')
    for (const name of groups) restore(name, savesOf(name, assets)[0])
  else {
    // Every group is compared before the first is uploaded.
    for (const name of groups) refuseLoss(name, savesOf(name, assets)[0])
    if (!isThere)
      release(
        'create',
        RELEASE,
        '--title',
        'Files of the working checkout',
        '--notes',
        'Written by tools/private-files.mjs of laststance/codebook.',
      )
    for (const name of groups) save(name, savesOf(name, assets))
    tellWhatElseIsOnlyHere()
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(folder, { recursive: true, force: true })
}

/** The names of a group's saves, the newest first. The list of files is uploaded last, so a save without one was cut off. */
function savesOf(name, assets) {
  return assets
    .filter((asset) => asset.startsWith(`${name}-`) && asset.endsWith('.txt'))
    .map((asset) => asset.slice(0, -'.txt'.length))
    .sort()
    .reverse()
}

function download(asset) {
  release('download', RELEASE, '--pattern', asset, '--dir', folder)
  return join(folder, asset)
}

function refuseLoss(name, newest) {
  if (!newest || isReplacing) return
  const archivedPath = join(root, 'artifacts/ARCHIVED.json')
  const archived = existsSync(archivedPath)
    ? Object.keys(JSON.parse(readFileSync(archivedPath, 'utf8')).folders)
    : []
  const lost = readFileSync(download(`${newest}.txt`), 'utf8')
    .split('\n')
    .filter((path) => path && !existsSync(join(root, path)))
    // The rotation moved these into releases of their own.
    .filter((path) => !archived.includes(path.split('/')[1]))
  if (lost.length > 0)
    throw new Error(
      `${name}: ${lost.length} files of the last save are not in this checkout, for example ${lost[0]}.\nFix: node tools/private-files.mjs restore ${name}, or save ${name} --replace when they are no longer needed`,
    )
}

/** Every file and link of a group in this checkout, as a path from its root. */
function filesOf(name) {
  const { paths, leaveOut } = GROUPS[name]
  const below = (path) => {
    if (NEVER_SAVED.test(path) || leaveOut?.test(path)) return []
    if (!lstatSync(join(root, path)).isDirectory()) return [path]
    return readdirSync(join(root, path)).flatMap((entry) =>
      below(`${path}/${entry}`),
    )
  }
  return paths.filter((path) => existsSync(join(root, path))).flatMap(below)
}

function save(name, former) {
  const files = filesOf(name)
  if (files.length === 0) {
    console.log(`${name}: nothing here; the last save stays`)
    return
  }
  const time = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const file = join(folder, `${name}-${time}.tar.gz`)
  const list = join(folder, `${name}-${time}.txt`)
  writeFileSync(list, files.join('\n') + '\n')
  run('tar', ['-czf', file, '-C', root, '-T', list])
  const bytes = statSync(file).size
  if (bytes >= LARGEST_ASSET_BYTES)
    throw new Error(
      `${name} is ${bytes} bytes, more than one asset holds: rotate artifacts first`,
    )
  release('upload', RELEASE, file)
  release('upload', RELEASE, list)
  for (const old of former.slice(SAVES_KEPT - 1))
    for (const ending of ['.txt', '.tar.gz'])
      release('delete-asset', RELEASE, `${old}${ending}`, '--yes')
  console.log(`${name}: saved ${files.length} files (${bytes} bytes)`)
}

/** Git keeps this in the checkout alone, and no save holds it: a deletion would lose it. */
function tellWhatElseIsOnlyHere() {
  const git = (...args) =>
    run('git', ['-C', root, ...args])
      .split('\n')
      .filter(Boolean)
  const branches = git(
    'for-each-ref',
    'refs/heads',
    '--format=%(refname:short)',
  )
  for (const branch of branches) {
    const [count] = git('rev-list', '--count', branch, '--not', '--remotes')
    if (count !== '0')
      console.log(`only here: branch ${branch}, ${count} commits`)
  }
  const stashes = git('stash', 'list').length
  if (stashes > 0) console.log(`only here: ${stashes} entries of git stash`)
  for (const line of git('worktree', 'list', '--porcelain')) {
    const path = /^worktree (.*)/.exec(line)?.[1]
    if (!path || !existsSync(path)) continue
    const changed =
      run('git', ['-C', path, 'status', '--short']).split('\n').length - 1
    if (changed > 0)
      console.log(`only here: ${changed} files not committed in ${path}`)
    const notes = join(path, '.gstack/tmp')
    // Every scan before a push writes pregate.json again.
    const own =
      path !== root && existsSync(notes)
        ? readdirSync(notes).filter((name) => name !== 'pregate.json')
        : []
    if (own.length > 0)
      console.log(`only here: ${own.length} notes in ${notes}`)
  }
}

function restore(name, newest) {
  if (!newest) {
    console.log(`${name}: never saved`)
    return
  }
  // A file that is there already stays as it is. GNU's -k would count each as an error.
  const keep = run('tar', ['--version']).includes('GNU')
    ? '--skip-old-files'
    : '-k'
  run('tar', [keep, '-xzf', download(`${newest}.tar.gz`), '-C', root])
  console.log(`${name}: restored`)
}
