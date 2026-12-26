import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { renderWikiPages } from '../../skills/codebook/render-wiki.mjs'

import { inSmallProject } from './utils/smallWiki.mjs'

/** A source long enough that the depth rules hold for its Wiki, which exempt a repository below 12 files and 1,200 lines. */
const LONG_SOURCE = 'export const row = 1\n'.repeat(1200)

/** One long explanation that only the named page holds. */
const explanationOf = (name) => `${name} ${'x'.repeat(1300)}.`

/**
 * Renders a deep enough Wiki of a repository that holds the given files beside its code and tells what the publisher says.
 * Called by the tests below.
 * @param {string[]} files - The other files of the repository.
 * @param {{ cited?: string[], excludedPaths?: string[], published?: { cited: string[], says?: string } }} [wiki] - The files a page of the candidate cites, what the candidate excludes, and the Wiki that stands in the output folder with the files it cites and with a sentence of its overview (`says`).
 * @returns {Promise<string>} `rendered`, or the refusal.
 */
const outcomeOf = (files, { cited = [], excludedPaths = [], published } = {}) =>
  inSmallProject(async (root, manifestOf) => {
    const texts = {
      'rows.ts': LONG_SOURCE,
      ...Object.fromEntries(files.map((path) => [path, 'on: push\n'])),
    }
    for (const [path, text] of Object.entries(texts)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
    const node = {
      id: 'rows',
      label: 'rows',
      row: 0,
      column: 0,
      sources: [
        { path: 'rows.ts', line: 1, endLine: 1, quote: 'export const row = 1' },
      ],
    }
    const wikiCiting = (paths, at, says = '') => {
      const manifest = manifestOf(
        ['index', 'alpha', 'beta'].map((name) => ({
          path: `${name}.html`,
          title: name,
          contentHtml: `<h2 id="top">${name}</h2><p>${explanationOf(name)}</p>${name === 'index' ? says : ''}<figure data-codebook-diagram="rows"></figure>`,
          ...(name === 'index' ? {} : { parent: 'index.html' }),
          sources: [
            'cache.ts',
            'rows.ts',
            ...(name === 'beta' ? paths : []),
          ].map((path) => ({ path, line: 1 })),
          diagrams: [
            {
              id: 'rows',
              title: 'Rows',
              caption: 'One part.',
              kind: 'flow',
              nodes: [node],
              edges: [],
            },
          ],
        })),
      )
      return {
        ...manifest,
        generated: { revision: '1234567890', at },
        excludedPaths,
        includedSources: [
          ...manifest.includedSources,
          ...['rows.ts', ...paths].map((path) => ({
            path,
            sha256: createHash('sha256').update(texts[path]).digest('hex'),
          })),
        ],
      }
    }
    const outputDirectory = join(root, '.codebook/wiki')
    if (published) {
      await mkdir(outputDirectory, { recursive: true })
      await writeFile(
        join(outputDirectory, 'codebook-wiki.json'),
        JSON.stringify(
          wikiCiting(published.cited, '2026-11-01', published.says),
        ),
      )
    }
    return renderWikiPages(wikiCiting(cited, '2026-12-26', published?.says), {
      projectRoot: root,
      outputDirectory,
    }).then(
      () => 'rendered',
      (error) => error.message,
    )
  })

// Value: protects=a newcomer who asks what runs on a pull request, a push or a release: a Wiki that says nothing of it is refused while the chat can still write it; fails_when=a repository with workflow files that no page cites is rendered, the refusal names no file or not what to say, or one cited workflow does not settle it; why_new=Cycle 0212: three of four measured Wikis cited no workflow, two of them although they had indexed all of them, and a reader found no answer; seam=none; no_claim=that the page explains the workflow it cites
test('a Wiki whose pages cite none of the repository’s workflows is refused with their names, and one that cites a workflow is rendered', async () => {
  // Arrange
  const workflows = [
    '.github/workflows/release.yml',
    '.github/workflows/test.yaml',
  ]

  // Act
  const without = await outcomeOf(workflows)
  const withOne = await outcomeOf(workflows, {
    cited: ['.github/workflows/test.yaml'],
  })

  // Assert
  assert.equal(
    without,
    'The Wiki does not say what runs on its own in this repository: no page cites .github/workflows/release.yml, .github/workflows/test.yaml. Index these files and say in one page or section what starts each of them, what it does, and when it is skipped, with the lines that decide it.',
  )
  assert.equal(withOne, 'rendered')
})

// Value: protects=the same newcomer in a repository of another host; fails_when=the automation of one of these hosts is not seen; why_new=Cycle 0212; seam=none; no_claim=hosts and files the list does not name
for (const path of [
  '.gitlab-ci.yml',
  '.circleci/config.yml',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
  'Jenkinsfile',
  '.buildkite/pipeline.yml',
  '.forgejo/workflows/test.yml',
])
  test(`a Wiki that cites nothing of ${path} is refused for the automation it leaves out`, async () => {
    // Arrange / Act
    const outcome = await outcomeOf([path])

    // Assert
    assert.ok(outcome.includes(`no page cites ${path}.`), outcome)
  })

// Value: protects=a chat from a refusal it cannot or need not meet: an owner excluded the folder, files that only lie beside workflows start nothing, and an update of a Wiki that never cited them, also one that only names one in a sentence, is about the changed source; fails_when=one of these candidates is refused, or an update that drops the only citation is rendered; why_new=Cycle 0212; seam=the published Wiki is a manifest written into the output folder; no_claim=that the skill does not ask an update for such a page
test('excluded workflows, a template beside them, and an update of a Wiki that cited none are rendered, and an update that drops the citation is refused', async () => {
  // Arrange
  const workflow = '.github/workflows/test.yaml'

  // Act
  const outcomes = {
    excluded: await outcomeOf([workflow], { excludedPaths: ['.github/'] }),
    template: await outcomeOf(['.github/ISSUE_TEMPLATE/config.yml']),
    noneBefore: await outcomeOf([workflow], { published: { cited: [] } }),
    onlyNamedBefore: await outcomeOf([workflow], {
      published: { cited: [], says: `<p>The checks of ${workflow} run.</p>` },
    }),
  }
  const dropped = await outcomeOf([workflow], {
    published: { cited: [workflow] },
  })

  // Assert
  assert.deepEqual(outcomes, {
    excluded: 'rendered',
    template: 'rendered',
    noneBefore: 'rendered',
    onlyNamedBefore: 'rendered',
  })
  assert.ok(dropped.includes(`no page cites ${workflow}.`), dropped)
})
