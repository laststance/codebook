import { readFigureSource, type FigureSource } from '../../wikiFigureSource'

import {
  DOOR_SOURCES,
  type ExplainerRecord,
  loadExplainerModule,
} from './explainerRecords'

/** The slot a chat writes into a page for each record. */
export const slotsOf = (records: readonly ExplainerRecord[]): string =>
  records
    .map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`)
    .join('')

/**
 * Draws records into a page of the invented project, or answers the refusal's sentence.
 * Called by the tests of the figures and of the small models.
 * @param records - The records as a chat writes them.
 * @param options.contentHtml - The page's content; one slot for each record when omitted.
 * @param options.version - The version of the field; 1 when omitted.
 * @param options.more - What the page's field holds beside its version and records.
 * @param options.language - The language the page's author writes in; none is named when omitted.
 * @param options.sources - The files; those of the invented project when omitted.
 * @param options.earlier - The files at earlier commits, by the commit's whole hash; none when omitted. Each was committed on 2026-11-02.
 * @returns The page's content with its figures, or the message of the refusal.
 */
export async function outcomeOf(
  records: readonly ExplainerRecord[],
  options: {
    contentHtml?: string
    more?: Record<string, unknown>
    version?: number
    language?: string
    sources?: Record<string, string[]>
    earlier?: Record<string, Record<string, string[]>>
  } = {},
): Promise<string> {
  const { renderWikiExplainers } = await loadExplainerModule()
  const sources = options.sources ?? DOOR_SOURCES
  const read = new Map<string, FigureSource>()
  const commits = Object.entries(options.earlier ?? {}).map(
    ([commit, files]) => ({
      commit,
      date: '2026-11-02',
      files: new Map(
        Object.entries(files).map(([path, lines]) => [
          path,
          readFigureSource(lines, path),
        ]),
      ),
    }),
  )
  try {
    return renderWikiExplainers(
      {
        contentHtml: options.contentHtml ?? slotsOf(records),
        language: options.language,
        explainers: { ...options.more, version: options.version ?? 1, records },
      },
      {
        paths: Object.keys(sources),
        sourceOf: (path) => {
          // A text of a record can be a word such as “constructor”, which is no file.
          const lines = Object.hasOwn(sources, path) ? sources[path] : undefined
          if (lines && !read.has(path))
            read.set(path, readFigureSource(lines, path))
          return read.get(path)
        },
        hrefOf: (path, line) => `vscode://sample/${path}:${line}`,
        earlierOf: (named, path) => {
          const found = commits.find(({ commit }) => commit.startsWith(named))
          if (!found)
            return {
              problem: `this repository holds no commit “${named}”.`,
              isAboutCommit: true,
            }
          const { commit, date, files } = found
          const source = files.get(path)
          const isGone = !Object.hasOwn(sources, path)
          return source
            ? { source, commit, date, isGone }
            : {
                problem: `“${path}” does not stand in ${commit.slice(0, 10)}.`,
                isMissing: true,
                commit,
                date,
                isGone,
              }
        },
        earlierSources: commits.flatMap(({ commit, files }) =>
          Array.from(files, ([path, source]): [string, FigureSource] => [
            `${path} at ${commit.slice(0, 7)}`,
            source,
          ]),
        ),
      },
    ).contentHtml
  } catch (error) {
    return (error as Error).message
  }
}

/** Lists the path of every text and number of a record, however deep it stands, so a test can replace each in turn. @example placesOf({ rows: [{ line: 3 }] }) // => ['rows.0.line'] */
export function placesOf(value: unknown, path = ''): string[] {
  if (typeof value !== 'object' || value === null) return [path]
  return Object.entries(value).flatMap(([key, nested]) =>
    placesOf(nested, path ? `${path}.${key}` : key),
  )
}

/** Answers a copy of a record with one place replaced, so a test changes one thing of a record that holds. @example withValueAt(record, 'rows.0.line', 2) */
export function withValueAt(
  record: ExplainerRecord,
  path: string,
  replacement: unknown,
): ExplainerRecord {
  const copy = structuredClone(record)
  const keys = path.split('.')
  const last = keys.pop() ?? ''
  const holder = keys.reduce<Record<string, unknown>>(
    (nested, key) => nested[key] as Record<string, unknown>,
    copy,
  )
  holder[last] = replacement
  return copy
}
