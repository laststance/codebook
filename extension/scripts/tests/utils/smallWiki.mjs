import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The one source file of the invented project, whose first line every citation of these tests quotes. */
const SOURCE = {
  path: 'cache.ts',
  text: 'export const limit = 3\nlet tries = 0\nconst wait = 200\n\nexport default wait\n',
}

/** The citation of that line, as a node and an arrow of a diagram record carry it. */
export const CITED_LINE = {
  path: 'cache.ts',
  line: 1,
  endLine: 1,
  quote: 'export const limit = 3',
}

/**
 * A flow diagram record of an invented project.
 *
 * Why it exists: a test of a drawing names only what it is about, the grid and the arrows. Called by the tests of the drawing and of the publisher's look at the figures.
 * @param {string} id - The diagram's id.
 * @param {[string, number, number][]} nodes - Each node's name, which is its label too, with its row and its column.
 * @param {[string, string, string, string?][]} arrows - Each arrow's start, end, label and, for a branch, its condition.
 * @returns The record.
 * @example flowRecord('save', [['form', 0, 0], ['store', 0, 1]], [['form', 'store', 'sends the text']])
 */
export function flowRecord(id, nodes, arrows) {
  return {
    id,
    title: `The way of ${id}`,
    caption: 'The store answers.',
    kind: 'flow',
    nodes: nodes.map(([name, row, column]) => ({
      id: name,
      label: name,
      row,
      column,
      sources: [CITED_LINE],
    })),
    edges: arrows.map(([from, to, label, condition], index) => ({
      id: `arrow-${index + 1}`,
      from,
      to,
      label,
      kind: condition ? 'branch' : 'call',
      ...(condition ? { condition } : {}),
      sources: [CITED_LINE],
    })),
  }
}

/**
 * Runs a test body with a project of one source file and removes it afterwards.
 *
 * Called by the tests that render or publish a whole small Wiki; the project is too small for the depth rules.
 * @param {(root: string, manifestOf: (pages: object[]) => object) => Promise<void>} body - The test's steps, given the project's folder and what makes a manifest of pages, each with a `path`, a `title`, its `contentHtml` and what else the test is about.
 * @returns What the body resolves with.
 * @example await inSmallProject(async (root, manifestOf) => { await renderWikiPages(manifestOf([{ path: 'index.html', title: 'Cache', contentHtml: '<h2 id="top">Limit</h2>' }]), { projectRoot: root, outputDirectory: join(root, 'wiki') }) })
 */
export async function inSmallProject(body) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-small-wiki-')),
  )
  await writeFile(join(root, SOURCE.path), SOURCE.text)
  const manifestOf = (pages) => ({
    schemaVersion: 1,
    readerVersion: 2,
    repositoryRoot: root,
    generated: { revision: '1234567890', at: '2026-12-26' },
    includedSources: [
      {
        path: SOURCE.path,
        sha256: createHash('sha256').update(SOURCE.text).digest('hex'),
      },
    ],
    excludedPaths: [],
    assets: [],
    pages: pages.map((page) => ({
      section: 'Guide',
      sources: [{ path: SOURCE.path, line: 1 }],
      outline: [{ id: 'top', label: page.title }],
      ...page,
    })),
  })
  try {
    return await body(root, manifestOf)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
