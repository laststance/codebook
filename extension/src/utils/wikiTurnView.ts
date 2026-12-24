import { posix } from 'node:path'

import { WIKI_EXCLUDED_TURN_NOTE } from '../constants'

import { describeWikiReading } from './describeWikiReading'
import type { WikiCitation, WikiTurn } from './storedWikiConversation'
import { wikiCitationUri } from './wikiCitationUri'
import type { WikiEditorScheme } from './wikiEditorSchemeOf'
import { wikiMarkdownBlocks, type WikiBlock } from './wikiMarkdownBlocks'
import type { WikiCitationLink } from './wikiMarkdownSpans'

/** A cited line as the page shows it: its number and the link that opens it. */
type WikiLineLink = { label: string; uri: string }

/** One turn as the page of a Wiki shows it. The page adds no fact of its own: every sentence and every link is made here. */
export type WikiTurnView = {
  id: number
  question: string
  state: WikiTurn['state']
  phase?: WikiTurn['phase']
  /** How long a running question runs already, by the clock of the editor's machine. */
  elapsedMs?: number
  /** The answer so far in the blocks the page draws. */
  blocks: WikiBlock[]
  /** The cited files, each with its lines. */
  sources: { path: string; lines: WikiLineLink[] }[]
  /** What the answer was written from and without. */
  notes: string[]
  /** Why there is no answer, or where the question waits. */
  note?: string
}

/** What a turn's view is made with. */
type WikiTurnViewer = {
  projectRoot: string
  editorScheme: WikiEditorScheme
  /** Epoch milliseconds. */
  now: number
  /** Whether the turn names a file the Wiki leaves out now. */
  isHidden: boolean
}

/** Words the cited lines: `21`, or `20–24`. @example lineLabelOf({ path: 'a.ts', line: 20, endLine: 24, sha256 }) // => '20–24' */
function lineLabelOf({ line, endLine }: WikiCitation): string {
  return endLine === undefined || endLine === line
    ? String(line)
    : `${line}–${endLine}`
}

/** Groups the citations by file, in the order the answer cites them, each line once. Called by {@link wikiTurnViewOf}. @example citedSourcesOf([a21, b3, a30], viewer).map((source) => source.path) // => ['a.ts', 'b.ts'] */
function citedSourcesOf(
  citations: readonly WikiCitation[],
  { projectRoot, editorScheme }: WikiTurnViewer,
): WikiTurnView['sources'] {
  const linesByPath = new Map<string, Map<string, WikiLineLink>>()
  for (const citation of citations) {
    const lines = linesByPath.get(citation.path) ?? new Map()
    linesByPath.set(citation.path, lines)
    const label = lineLabelOf(citation)
    if (!lines.has(label))
      lines.set(label, {
        label,
        uri: wikiCitationUri(projectRoot, editorScheme, citation),
      })
  }
  return [...linesByPath].map(([path, lines]) => ({
    path,
    lines: [...lines.values()],
  }))
}

/** Gives the link a mark of the answer stands for: `BashResult.tsx:21`, or the whole path when two cited files share a name. Called by {@link wikiTurnViewOf}. @example citationLinksOf(turn, viewer)('S1:21') // => { label: 'BashResult.tsx:21', title: 'src/BashResult.tsx:21', uri } */
function citationLinksOf(
  { citations }: WikiTurn,
  { projectRoot, editorScheme }: WikiTurnViewer,
): (mark: string) => WikiCitationLink | undefined {
  const paths = new Set(Object.values(citations).map(({ path }) => path))
  const names = [...paths].map((path) => posix.basename(path))
  return (mark) => {
    const citation = citations[mark]
    if (!citation) return undefined
    const name = posix.basename(citation.path)
    const isShared = names.indexOf(name) !== names.lastIndexOf(name)
    const lines = lineLabelOf(citation)
    return {
      label: `${isShared ? citation.path : name}:${lines}`,
      title: `${citation.path}:${lines}`,
      uri: wikiCitationUri(projectRoot, editorScheme, citation),
    }
  }
}

/** Lists what the page says under an answer; a citation is asked for once the answer is complete. Called by {@link wikiTurnViewOf}. */
function notesOf(turn: WikiTurn, citationCount: number): string[] {
  if (turn.state !== 'done') return []
  return [
    ...(citationCount > 0
      ? []
      : ['This answer names no source line. Check it before you rely on it.']),
    ...describeWikiReading(turn.readSources, turn.notSeen),
  ]
}

/**
 * Makes the view of one turn for the page of its Wiki.
 * Called by the Wiki reader for each turn that changed since the page last asked.
 * @param turn - The turn as the window holds it.
 * @param viewer - Whose links it carries, when it is, and whether the turn may be shown.
 * @returns The view. A turn that read a file the Wiki leaves out by now keeps its question alone, so the page never names that file.
 * @example wikiTurnViewOf(turn, { projectRoot: '/repo', editorScheme: 'vscode', now: Date.now(), isHidden: false }).sources[0]?.path // => 'src/a.ts'
 */
export function wikiTurnViewOf(
  turn: WikiTurn,
  viewer: WikiTurnViewer,
): WikiTurnView {
  const { id, question, state, phase, note } = turn
  const base = { id, question, state }
  const citations = Object.values(turn.citations)
  if (viewer.isHidden)
    return {
      ...base,
      blocks: [],
      sources: [],
      notes: [],
      note: WIKI_EXCLUDED_TURN_NOTE,
    }
  return {
    ...base,
    ...(state === 'running'
      ? { phase, elapsedMs: Math.max(0, viewer.now - Date.parse(turn.askedAt)) }
      : {}),
    blocks: wikiMarkdownBlocks(turn.text, citationLinksOf(turn, viewer)),
    sources: citedSourcesOf(citations, viewer),
    notes: notesOf(turn, citations.length),
    ...(note === undefined ? {} : { note }),
  }
}
