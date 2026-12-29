#!/usr/bin/env node
/**
 * Keeps what a checkout needs but this public repository must not hold: local settings, notes of unfinished work, evidence.
 *
 *   node tools/private-files.mjs save                    before a checkout is deleted or handed over, and at a pause
 *   node tools/private-files.mjs restore [<group>…]      in a new clone; `node tools/setup.mjs` restores settings and notes
 *
 * Groups: settings (editor and agent settings, local skills), notes (.gstack/tmp), evidence (artifacts/ of the cycles that the
 * rotation has not archived). Each is one asset of the release `checkout-files` of the private repository that also holds the
 * rotated artifacts; a save replaces the one before. Restore keeps every file that is there already.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const REPOSITORY =
  process.env.CODEBOOK_PRIVATE_REPOSITORY ?? 'ryota-murakami/codebook-artifacts'
const RELEASE = 'checkout-files'
// GitHub takes no larger asset.
const LARGEST_ASSET_BYTES = 2 * 1024 ** 3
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
    leaveOut: [],
  },
  notes: {
    paths: ['.gstack/tmp'],
    // Links into ~/.cua, where the machines' credentials are.
    leaveOut: ['.gstack/tmp/*/cuahome'],
  },
  evidence: {
    paths: ['artifacts'],
    // Written again by the gate, the package script, the QA build and the rotation.
    leaveOut: [
      'artifacts/gate',
      'artifacts/packages',
      'artifacts/qa',
      'artifacts/.rotate-tmp',
      'artifacts/ARCHIVED.json',
    ],
  },
}

const run = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
// The main checkout owns these files; a worktree has none of them.
const root = resolve(
  run('git', [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]).trim(),
  '..',
)
const [mode, ...named] = process.argv.slice(2)
const groups = named.length > 0 ? named : Object.keys(GROUPS)
if (
  !['save', 'restore'].includes(mode) ||
  !groups.every((name) => Object.hasOwn(GROUPS, name))
) {
  console.error(
    'Usage: node tools/private-files.mjs save|restore [settings] [notes] [evidence]',
  )
  process.exit(2)
}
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
  if (mode === 'save') save()
  else restore()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(folder, { recursive: true, force: true })
}

function save() {
  const releases = run('gh', [
    'release',
    'list',
    '--repo',
    REPOSITORY,
    '--limit',
    '1000',
    '--json',
    'tagName',
    '--jq',
    '.[].tagName',
  ]).split('\n')
  if (!releases.includes(RELEASE))
    run('gh', [
      'release',
      'create',
      RELEASE,
      '--repo',
      REPOSITORY,
      '--title',
      'Files of the working checkout',
      '--notes',
      'Written by tools/private-files.mjs of laststance/codebook; each save replaces the one before.',
    ])
  for (const name of groups) {
    const { paths, leaveOut } = GROUPS[name]
    const present = paths.filter((path) => existsSync(join(root, path)))
    if (present.length === 0) {
      console.log(`${name}: nothing here; the saved one stays`)
      continue
    }
    const file = join(folder, `${name}.tar.gz`)
    run('tar', [
      '-czf',
      file,
      '-C',
      root,
      ...['node_modules', '.DS_Store', ...leaveOut].flatMap((pattern) => [
        '--exclude',
        pattern,
      ]),
      ...present,
    ])
    const bytes = statSync(file).size
    if (bytes >= LARGEST_ASSET_BYTES)
      throw new Error(
        `${name} is ${bytes} bytes, more than one asset holds: rotate artifacts first`,
      )
    run('gh', [
      'release',
      'upload',
      RELEASE,
      file,
      '--repo',
      REPOSITORY,
      '--clobber',
    ])
    console.log(`${name}: saved ${present.join(', ')} (${bytes} bytes)`)
  }
}

function restore() {
  for (const name of groups) {
    const asset = `${name}.tar.gz`
    run('gh', [
      'release',
      'download',
      RELEASE,
      '--repo',
      REPOSITORY,
      '--pattern',
      asset,
      '--dir',
      folder,
    ])
    // -k: a file that is there already stays as it is.
    run('tar', ['-xzkf', join(folder, asset), '-C', root])
    console.log(`${name}: restored`)
  }
}
