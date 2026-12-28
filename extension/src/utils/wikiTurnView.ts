import { posix } from 'node:path'

import { WIKI_EXCLUDED_TURN_NOTE } from '../constants'

import {
  describeChangedSources,
  describeWikiReading,
} from './describeWikiReading'
import { sectionsNearCitations } from './sectionsNearCitations'
import type { WikiCitation, WikiTurn } from './storedWikiConversation'
import { wikiCitationUri } from './wikiCitationUri'
import type { WikiEditorScheme } from './wikiEditorSchemeOf'
import { wikiMarkdownBlocks, type WikiBlock } from './wikiMarkdownBlocks'
import type { WikiCitationLink } from './wikiMarkdownSpans'
import type { WikiSection } from './wikiSectionsOf'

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
  /** The sections of the Wiki that explain the cited lines, best first: those the page names, and one more for the one the reader has open. */
  explainedIn: Pick<WikiSection, 'address' | 'label'>[]
  /** The language the names of these sections are written in, where the Wiki declares it. */
  explainedInLanguage?: string
  /** What the learner has to know before they rely on the answer. */
  notes: string[]
  /** What the answer was written without, which the page shows with the cited files on demand. */
  gaps: string[]
  /** What the page shows in place of both until the learner opens them; empty when there is neither. */
  basis: string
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
  /** The sections of the present Wiki, and the language it is written in. */
  sections: readonly WikiSection[]
  language: string | undefined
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

/** Gives the link a mark of the answer stands for: `ResultList.tsx:21`, or the whole path when two cited files share a name. Called by {@link wikiTurnViewOf}. @example citationLinksOf(turn, viewer)('S1:21') // => { label: 'ResultList.tsx:21', title: 'src/ResultList.tsx:21', uri } */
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
    ...describeChangedSources(turn.notSeen),
  ]
}

/** Names in a few words what stands behind an answer: how many files it cites, and that something was not read. Called by {@link wikiTurnViewOf}. @example basisOf(2, 1) // => '2 sources · what was not read' */
function basisOf(sourceCount: number, gapCount: number): string {
  return [
    ...(sourceCount
      ? [`${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}`]
      : []),
    ...(gapCount ? ['what was not read'] : []),
  ].join(' · ')
}

/**
 * Makes the view of one turn for the page of its Wiki.
 * Called by the Wiki reader for each turn that changed since the page last asked.
 * @param turn - The turn as the window holds it.
 * @param viewer - Whose links it carries, when it is, and whether the turn may be shown.
 * @returns The view. A turn that read a file the Wiki leaves out by now keeps its question alone, so the page never names that file.
 * @example wikiTurnViewOf(turn, { projectRoot: '/repo', editorScheme: 'vscode', now: Date.now(), isHidden: false, sections: [], language: 'en' }).sources[0]?.path // => 'src/a.ts'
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
      explainedIn: [],
      notes: [],
      gaps: [],
      basis: '',
      note: WIKI_EXCLUDED_TURN_NOTE,
    }
  const sources = citedSourcesOf(citations, viewer)
  // An answer that was stopped may not have come to its point yet, so it names no section.
  const explainedIn =
    state === 'done'
      ? sectionsNearCitations(citations, viewer.sections).map(
          ({ address, label }) => ({ address, label }),
        )
      : []
  const gaps =
    state === 'done' ? describeWikiReading(turn.readSources, turn.notSeen) : []
  return {
    ...base,
    ...(state === 'running'
      ? { phase, elapsedMs: Math.max(0, viewer.now - Date.parse(turn.askedAt)) }
      : {}),
    blocks: wikiMarkdownBlocks(turn.text, citationLinksOf(turn, viewer)),
    sources,
    explainedIn,
    ...(explainedIn.length && viewer.language
      ? { explainedInLanguage: viewer.language }
      : {}),
    notes: notesOf(turn, citations.length),
    gaps,
    basis: basisOf(sources.length, gaps.length),
    ...(note === undefined ? {} : { note }),
  }
}
