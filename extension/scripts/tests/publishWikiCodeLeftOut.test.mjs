import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  publishWiki,
} from '../../skills/codebook/publish-wiki.mjs'

/**
 * Makes a project with the given files and a prepared candidate whose one page explains `a.ts`.
 * @param context - The test, which removes the folder.
 * @param files - File text by relative path.
 * @returns The arguments of a publish.
 */
async function candidateOf(context, files) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-left-out-')),
  )
  context.after(() => rm(root, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const outputDirectory = join(root, '.codebook/wiki')
  const { stage } = await prepareWikiStage({
    projectRoot: root,
    outputDirectory,
  })
  await writeFile(
    join(stage, 'codebook-wiki.json'),
    JSON.stringify({
      schemaVersion: 1,
      readerVersion: 2,
      repositoryRoot: root,
      assets: [],
      excludedPaths: [],
      generated: { at: '2026-12-23T00:00:00Z', workingTree: 'clean' },
      includedSources: [
        {
          path: 'a.ts',
          sha256: createHash('sha256').update(files['a.ts']).digest('hex'),
        },
      ],
      pages: [
        {
          path: 'index.html',
          title: 'Overview',
          section: 'Guide',
          contentHtml: '<h2 id="flow">Flow</h2><p>Text.</p>',
          sources: [{ path: 'a.ts', line: 1 }],
          outline: [{ id: 'flow', label: 'Flow' }],
        },
      ],
    }),
  )
  return { projectRoot: root, outputDirectory, stageDirectory: stage }
}

const FILES = {
  'a.ts': 'export const a = 1;\n',
  'overlay/Bar.swift': 'struct Bar {}\n',
  'scripts/ctl': '#!/bin/bash\necho hi\n',
  LICENSE: 'MIT License\n',
}

// Value: protects=the agent hears, before and at the publish, that its Wiki forgot the Swift part and the main script of the repository; fails_when=either answer names nothing, or the publish is refused; no_claim=that the agent acts on it
test('a preview and a publish both name tracked code that the Wiki leaves out, and neither is refused', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)
  execFileSync('git', ['init', '-q'], { cwd: candidate.projectRoot })
  execFileSync('git', ['add', 'a.ts', 'overlay', 'scripts', 'LICENSE'], {
    cwd: candidate.projectRoot,
  })

  // Act
  const preview = await publishWiki({ ...candidate, renderOnly: true })
  const publish = await publishWiki(candidate)

  // Assert
  const expected = { count: 2, paths: ['overlay/Bar.swift', 'scripts/ctl'] }
  assert.deepEqual(preview.codeLeftOut, expected)
  assert.deepEqual(publish.codeLeftOut, expected)
  assert.equal(publish.publishedFiles > 0, true)
})

// Value: protects=the publisher and the reader judge a large file alike; fails_when=the bytes right behind the first 1 MiB are looked at, so a file whose looked-at part is text is named nowhere
test('a left-out file with a NUL right behind its first 1 MiB is named as code', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, { 'a.ts': FILES['a.ts'] })
  execFileSync('git', ['init', '-q'], { cwd: candidate.projectRoot })
  await writeFile(
    join(candidate.projectRoot, 'Large.swift'),
    Buffer.concat([Buffer.alloc(1_048_576, 'a'), Buffer.from([0])]),
  )

  // Act
  const { codeLeftOut } = await publishWiki({ ...candidate, renderOnly: true })

  // Assert
  assert.deepEqual(codeLeftOut, { count: 1, paths: ['Large.swift'] })
})

// Value: protects=a folder without Git publishes, and its author learns that nobody looked for forgotten code; fails_when=the missing file list refuses the publish, invents a list or reads as nothing left out; no_claim=which files such a folder holds
test('a project without a Git repository publishes, and the answer says that left-out code was not looked for', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)

  // Act
  const publish = await publishWiki(candidate)

  // Assert
  assert.equal('codeLeftOut' in publish, false)
  assert.equal(
    publish.codeLeftOutUnchecked,
    'This project is in no Git repository, so code files that the Wiki leaves out were not looked for.',
  )
})

// Protects: the agent is not told to index what a tool wrote, and is told about code in a folder called build.
test('the list leaves out ignored, installed and generated files, and names new code in a folder called build', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, {
    'a.ts': FILES['a.ts'],
    '.gitignore': 'dist/\n',
    '.gitattributes':
      '*.client.ts linguist-generated\n*.pb.go linguist-generated=true\n',
    'composer.json': '{}\n',
    'dist/main.js': 'export {}\n',
    'vendor/acme/Day.php': '<?php\n',
    'src/api.client.ts': 'export {}\n',
    'src/door.pb.go': 'package door\n',
    'src/messages.ts': '// @generated by a tool\nexport {}\n',
    'src/build/plan.ts': 'export {}\n',
  })
  execFileSync('git', ['init', '-q'], { cwd: candidate.projectRoot })
  execFileSync('git', ['add', 'src/door.pb.go'], {
    cwd: candidate.projectRoot,
  })

  // Act
  const { codeLeftOut } = await publishWiki({ ...candidate, renderOnly: true })

  // Assert
  assert.deepEqual(codeLeftOut, { count: 1, paths: ['src/build/plan.ts'] })
})

// Value: protects=every named path can be indexed, so the list can become empty; fails_when=a new file is missing from it, or a deleted file, a submodule folder named like code or a link out of the project stands in it; no_claim=sparse checkouts and merge conflicts (codeLeftOutOf's own tests)
test('the list names new files and leaves out paths that are no file of the project', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)
  const root = candidate.projectRoot
  const git = (...command) => execFileSync('git', command, { cwd: root })
  git('init', '-q')
  await writeFile(join(root, 'gone.swift'), 'struct Gone {}\n')
  await symlink('/etc/hosts', join(root, 'outside.ts'))
  git(
    'add',
    'a.ts',
    'overlay',
    'scripts',
    'LICENSE',
    'gone.swift',
    'outside.ts',
  )
  git(
    'update-index',
    '--add',
    '--cacheinfo',
    `160000,${'1'.repeat(40)},third_party/llama.cpp`,
  )
  await mkdir(join(root, 'third_party/llama.cpp'), { recursive: true })
  await rm(join(root, 'gone.swift'))
  await writeFile(join(root, 'New.swift'), 'struct New {}\n')

  // Act
  const { codeLeftOut } = await publishWiki({ ...candidate, renderOnly: true })

  // Assert
  assert.deepEqual([...codeLeftOut.paths].sort(), [
    'New.swift',
    'overlay/Bar.swift',
    'scripts/ctl',
  ])
})

// Value: protects=a code file whose name begins with a space is named as it is, also when Git lists it first; fails_when=the space at the edge of Git's whole answer is trimmed, so another name is looked for and the file is told nowhere; no_claim=names that hold a line end
test('a left-out file whose name begins with a space is named with the space', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)
  const root = candidate.projectRoot
  execFileSync('git', ['init', '-q'], { cwd: root })
  await writeFile(join(root, ' App.swift'), 'struct App {}\n')

  // Act
  const { codeLeftOut } = await publishWiki({ ...candidate, renderOnly: true })

  // Assert
  assert.deepEqual(codeLeftOut, {
    count: 3,
    paths: [' App.swift', 'overlay/Bar.swift', 'scripts/ctl'],
  })
})

// Value: protects=the agent does not take an unfinished look for a complete Wiki; fails_when=a Git that ran into the time or the output limit, failed or is missing answers like a Wiki that leaves nothing out, or refuses the publish; no_claim=that the agent compares the files itself
for (const { when, git, sentence } of [
  {
    when: 'runs longer than three seconds',
    git: '#!/bin/sh\nexec /bin/sleep 30\n',
    sentence:
      "Git did not list the repository's files within 3 seconds, so code files that the Wiki leaves out were not looked for.",
  },
  {
    when: 'lists more than 16 MiB of names',
    git: '#!/bin/sh\nexec /usr/bin/yes a-long-file-name\n',
    sentence:
      'Git listed more than 16 MiB of file names, so code files that the Wiki leaves out were not looked for.',
  },
  {
    when: 'fails in the repository',
    git: "#!/bin/sh\necho 'fatal: detected dubious ownership in repository' >&2\nexit 128\n",
    sentence:
      "Git could not list the repository's files, so code files that the Wiki leaves out were not looked for.",
  },
  {
    when: 'is not on PATH',
    git: undefined,
    sentence:
      'Git was not found on PATH, so code files that the Wiki leaves out were not looked for.',
  },
])
  test(`the answer says that left-out code was not looked for when Git ${when}, and the Wiki is published`, async (context) => {
    // Arrange: the only folder of PATH holds the Git of this case.
    const candidate = await candidateOf(context, FILES)
    const programs = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-wiki-git-')),
    )
    const path = process.env.PATH
    context.after(async () => {
      process.env.PATH = path
      await rm(programs, { recursive: true, force: true })
    })
    if (git !== undefined)
      await writeFile(join(programs, 'git'), git, { mode: 0o755 })
    process.env.PATH = programs

    // Act
    const publish = await publishWiki(candidate)

    // Assert
    assert.equal(publish.codeLeftOutUnchecked, sentence)
    assert.equal('codeLeftOut' in publish, false)
    assert.equal(publish.publishedFiles > 0, true)
  })

// Value: protects=a cloned repository cannot have its own program run in Git's place, also when PATH names its folder through a link; fails_when=the publisher starts it; no_claim=a program the learner put into another folder of PATH
test('a git program that lies in the project is never started', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)
  const root = candidate.projectRoot
  await mkdir(join(root, 'bin'))
  await writeFile(join(root, 'bin/git'), '#!/bin/sh\n')
  await chmod(join(root, 'bin/git'), 0o755)
  const links = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-links-')),
  )
  context.after(() => rm(links, { recursive: true, force: true }))
  await symlink(join(root, 'bin'), join(links, 'bin'))
  const started = []
  const system = {
    platform: process.platform,
    environment: {
      PATH: [join(root, 'bin'), join(links, 'bin'), 'bin'].join(':'),
    },
    run: async () => undefined,
    runWhole: async (program) => {
      started.push(program)
      return { error: null, stdout: '', stderr: '' }
    },
  }

  // Act
  await publishWiki({ ...candidate, renderOnly: true, system })

  // Assert
  assert.deepEqual(started, [])
})

// Value: protects=the listing starts no program that a repository's own configuration names; fails_when=Git runs with the fsmonitor program or may fetch missing objects; no_claim=what Git does with both switches
test('Git lists the files without the repository fsmonitor and without fetching', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)
  const calls = []
  const system = {
    platform: process.platform,
    environment: process.env,
    run: async () => undefined,
    runWhole: async (_program, args, environment) => {
      calls.push({ args, noFetch: environment.GIT_NO_LAZY_FETCH })
      return { error: null, stdout: '', stderr: '' }
    },
  }

  // Act
  await publishWiki({ ...candidate, renderOnly: true, system })

  // Assert
  assert.equal(calls.length, 1)
  assert.equal(calls[0].noFetch, '1')
  assert.ok(calls[0].args.includes('core.fsmonitor=false'))
})
