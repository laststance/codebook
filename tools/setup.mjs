#!/usr/bin/env node
/**
 * Makes a new clone (or worktree) of this repository ready for work, and tells what is missing in one that is not.
 *
 *   node tools/setup.mjs            does every step whose result is missing; safe to run again
 *   node tools/setup.mjs --check    changes nothing; exits 1 when something the work needs is missing
 *
 * Any Node from 22 on starts it. Afterwards: `source tools/env.sh`, then the commands of AGENTS.md.
 * The native-check machine has a setup of its own: tools/qa-vm/setup-guest.sh.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HOME = homedir()
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const isCheckOnly = process.argv.includes('--check')
const textOf = (path) => readFileSync(join(root, path), 'utf8').trim()
const nodeVersion = textOf('.node-version')
const bunVersion = textOf('.bun-version')
const { packageManager } = JSON.parse(textOf('extension/package.json'))
const pnpmVersion = packageManager.split(/[@+]/)[1]
const platform = { darwin: 'darwin', linux: 'linux' }[process.platform]
if (!platform)
  throw new Error('Windows: work in WSL2, where this script runs as on Linux.')

/** Runs a command with what tools/env.sh sets, as the work itself does. Its output goes to the terminal unless it is read. */
const inEnvironment = (command, { isRead = false } = {}) =>
  spawnSync(
    'bash',
    ['-c', `. "$0/tools/env.sh" && cd "$0" && ${command}`, root],
    {
      encoding: 'utf8',
      stdio: [
        'ignore',
        isRead ? 'pipe' : 'inherit',
        isRead ? 'ignore' : 'inherit',
      ],
    },
  )
const answerOf = (command) =>
  (inEnvironment(command, { isRead: true }).stdout ?? '').trim()
const succeeds = (command) =>
  inEnvironment(command, { isRead: true }).status === 0
const mustRun = (command) => {
  if (inEnvironment(command).status !== 0) throw new Error(`failed: ${command}`)
}

/**
 * Downloads an archive, compares it with the list of checksums its maker publishes and moves its folder into place.
 * @param address - Folder of the release; the archive and the list stand in it.
 */
const install = async ({ address, archive, target, binary }) => {
  // Beside its place: a folder cannot be moved from another disk, as /tmp is in Linux.
  mkdirSync(dirname(target), { recursive: true })
  const work = mkdtempSync(join(dirname(target), '.setup-'))
  try {
    const download = async (name) => {
      const response = await fetch(`${address}/${name}`)
      if (!response.ok)
        throw new Error(`${address}/${name}: ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    }
    const [bytes, list] = await Promise.all([
      download(archive),
      download('SHASUMS256.txt'),
    ])
    const expected = list
      .toString()
      .split('\n')
      .find((line) => line.endsWith(` ${archive}`))
      ?.split(' ')[0]
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error(`${archive} does not have its maker's checksum`)
    writeFileSync(join(work, archive), bytes)
    if (archive.endsWith('.zip'))
      execFileSync('unzip', ['-q', join(work, archive), '-d', work])
    else execFileSync('tar', ['-xf', join(work, archive), '-C', work])
    const unpacked = join(
      work,
      basename(archive).replace(/\.(zip|tar\.gz)$/, ''),
    )
    mkdirSync(dirname(join(target, binary)), { recursive: true })
    // Node's archive has a bin folder of its own, Bun's holds the program alone.
    const source = existsSync(join(unpacked, 'bin')) ? 'bin' : ''
    if (source) {
      rmSync(target, { recursive: true, force: true })
      renameSync(unpacked, target)
    } else renameSync(join(unpacked, 'bun'), join(target, binary))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

const launchAgent = join(
  HOME,
  'Library/LaunchAgents/io.laststance.codebook.session-watch.plist',
)
/** The checkout that worktrees belong to; the watcher has to run from one that stays. */
const mainCheckout = () =>
  dirname(answerOf('git rev-parse --path-format=absolute --git-common-dir'))
/** Asks the system for the watcher it starts, so a setup elsewhere never takes the place of one that works. */
const isWatcherStarted = () => {
  const loaded = answerOf(
    `launchctl print gui/$(id -u)/io.laststance.codebook.session-watch`,
  )
  const watcher = /^\s*(\/.*session-watch\.mjs)$/m.exec(loaded)?.[1]
  const program = /^\s*program = (\/.*)$/m.exec(loaded)?.[1]
  return Boolean(
    watcher && existsSync(watcher) && program && existsSync(program),
  )
}

const steps = [
  {
    name: `Node ${nodeVersion}`,
    isDone: () => answerOf('node --version') === `v${nodeVersion}`,
    act: () =>
      install({
        address: `https://nodejs.org/dist/v${nodeVersion}`,
        archive: `node-v${nodeVersion}-${platform}-${process.arch}.tar.gz`,
        target: join(HOME, '.cache/node-versions', nodeVersion),
        binary: 'bin/node',
      }),
  },
  {
    name: `Bun ${bunVersion}`,
    isDone: () => answerOf('bun --version') === bunVersion,
    act: () =>
      install({
        address: `https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}`,
        archive: `bun-${platform}-${process.arch === 'arm64' ? 'aarch64' : 'x64'}.zip`,
        target: join(HOME, '.cache/bun-versions', bunVersion),
        binary: 'bin/bun',
      }),
  },
  {
    name: `pnpm ${pnpmVersion}`,
    // pnpm changes to the version that package.json names by itself; it only has to be there.
    isDone: () => answerOf('cd extension && pnpm --version') === pnpmVersion,
    act: () => mustRun(`npm install --global pnpm@${pnpmVersion}`),
  },
  {
    name: 'Packages of the extension, with the commit hook',
    isDone: () =>
      succeeds(
        'test -x "$(git rev-parse --path-format=absolute --git-path hooks/pre-commit)" && { cmp extension/pnpm-lock.yaml extension/node_modules/.pnpm/lock.yaml || test extension/node_modules/.modules.yaml -nt extension/pnpm-lock.yaml; }',
      ),
    act: () => mustRun('pnpm --dir extension install --frozen-lockfile'),
  },
  {
    name: 'Reader DOM tools',
    // Installed after the lockfile last changed, and the browser tool's own video encoder is there.
    isDone: () =>
      succeeds(
        'cd .github/reader-dom && test -x node_modules/.bin/playwright-cli && test node_modules/.package-lock.json -nt package-lock.json && ls -d ~/Library/Caches/ms-playwright/ffmpeg-* ~/.cache/ms-playwright/ffmpeg-* | grep -q .',
      ),
    act: () =>
      mustRun(
        'cd .github/reader-dom && npm ci --ignore-scripts && playwright-cli install-browser ffmpeg',
      ),
  },
  {
    name: 'Local settings and notes of unfinished work (private repository)',
    // The scan before a push makes .gstack/tmp too, so the settings tell whether a restore was here.
    isDone: () =>
      ['.claude/settings.local.json', '.gstack/tmp'].every((path) =>
        existsSync(join(mainCheckout(), path)),
      ),
    act: () => mustRun('node tools/private-files.mjs restore settings notes'),
    // Only the owner's account can read them, and the code can be worked on without them.
    isOptional: true,
  },
  ...(process.platform === 'darwin'
    ? [
        {
          name: 'Session watch, every 10 minutes',
          isDone: isWatcherStarted,
          act: () => {
            const state = join(HOME, '.local/state/codebook/session-watch')
            mkdirSync(state, { recursive: true })
            mkdirSync(dirname(launchAgent), { recursive: true })
            writeFileSync(
              launchAgent,
              `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>io.laststance.codebook.session-watch</string>
	<key>ProgramArguments</key>
	<array>
		<string>${answerOf('command -v node')}</string>
		<string>${mainCheckout()}/tools/session-watch/session-watch.mjs</string>
		<string>--sample</string>
	</array>
	<key>StartInterval</key>
	<integer>600</integer>
	<key>RunAtLoad</key>
	<true/>
	<key>StandardErrorPath</key>
	<string>${state}/launchd.err</string>
	<key>ProcessType</key>
	<string>Background</string>
</dict>
</plist>
`,
            )
            const domain = `gui/${process.getuid()}`
            // Fails when none is loaded, which is as good.
            spawnSync('launchctl', ['bootout', domain, launchAgent])
            execFileSync('launchctl', ['bootstrap', domain, launchAgent])
          },
          isOptional: true,
        },
      ]
    : []),
]

// What a script should not install by itself: programs with accounts, or of the whole machine.
const programs = [
  ['gh', 'gh auth status', 'brew install gh, then gh auth login'],
  [
    'Chrome',
    process.platform === 'darwin'
      ? 'test -d "/Applications/Google Chrome.app"'
      : 'command -v google-chrome',
    'google.com/chrome (Reader DOM checks)',
  ],
  [
    'gstack',
    'test -x ~/.claude/skills/gstack/bin/gstack-skill-start',
    'the skills of AGENTS.md "Skills"',
  ],
  [
    'codex',
    'codex --version',
    'brew install codex, then codex login (outside reviews)',
  ],
  ['cua', 'cua --version', 'cua.ai (the machine for native checks)'],
  [
    'ffmpeg',
    'ffmpeg -version && ffprobe -version',
    'brew install ffmpeg (frames of recordings)',
  ],
  [
    'tesseract',
    'tesseract --version',
    'brew install tesseract (text in frames)',
  ],
]

let missing = 0
for (const { name, isDone, act, isOptional } of steps) {
  if (isDone()) {
    console.log(`✓ ${name}`)
    continue
  }
  if (isCheckOnly) {
    console.log(`✗ ${name}`)
    if (!isOptional) missing++
    continue
  }
  console.log(`… ${name}`)
  try {
    await act()
    if (!isDone()) throw new Error('done, but its result is not there')
    console.log(`✓ ${name}`)
  } catch (error) {
    console.log(`✗ ${name}: ${error.message}`)
    if (!isOptional) missing++
  }
}
const absent = programs.filter(([, command]) => !succeeds(command))
for (const [name, , way] of absent)
  console.log(`– ${name} is not ready: ${way}`)
if (missing > 0)
  console.log(
    `${missing} missing${isCheckOnly ? ': run node tools/setup.mjs' : ''}`,
  )
else
  console.log(
    `Ready${absent.length > 0 ? ', but for what needs the programs above' : ''}. Next: source tools/env.sh`,
  )
process.exit(missing > 0 ? 1 : 0)
