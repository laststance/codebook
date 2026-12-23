import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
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
  'hud/Bar.swift': 'struct Bar {}\n',
  'scripts/dw': '#!/bin/bash\necho hi\n',
  LICENSE: 'MIT License\n',
}

// Value: protects=the agent hears, before and at the publish, that its Wiki forgot the Swift part and the main script of the repository; fails_when=either answer names nothing, or the publish is refused; no_claim=that the agent acts on it
test('a preview and a publish both name tracked code that the Wiki leaves out, and neither is refused', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)
  execFileSync('git', ['init', '-q'], { cwd: candidate.projectRoot })
  execFileSync('git', ['add', 'a.ts', 'hud', 'scripts', 'LICENSE'], {
    cwd: candidate.projectRoot,
  })

  // Act
  const preview = await publishWiki({ ...candidate, renderOnly: true })
  const publish = await publishWiki(candidate)

  // Assert
  const expected = { count: 2, paths: ['hud/Bar.swift', 'scripts/dw'] }
  assert.deepEqual(preview.codeLeftOut, expected)
  assert.deepEqual(publish.codeLeftOut, expected)
  assert.equal(publish.publishedFiles > 0, true)
})

// Value: protects=a folder without Git publishes as before; fails_when=the missing file list refuses the publish or invents a list; no_claim=which files such a folder holds
test('a project without a Git repository publishes without the list', async (context) => {
  // Arrange
  const candidate = await candidateOf(context, FILES)

  // Act
  const publish = await publishWiki(candidate)

  // Assert
  assert.equal('codeLeftOut' in publish, false)
})
