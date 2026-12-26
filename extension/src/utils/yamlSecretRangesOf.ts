import {
  isAlias,
  isCollection,
  isNode,
  isPair,
  isScalar,
  parseAllDocuments,
  Scalar,
  visit,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml'

import type { TextRange } from './maskedSource'
import { lineAt } from './sourcePlaces'

/** A key beside a name that holds the value, in any item: `- name: DB_PASSWORD` and below it `value: …`. */
const VALUE_KEY = /^(?:value|default|content|data)$/i
/** The keys beside a secret's name that never hold its value; every other one may, whatever it is called. */
const DESCRIBING_KEY =
  /^(?:name|key|id|title|description|type|required|optional|sensitive|in|if|uses|with|env|run|shell|needs|permissions|valueFrom)$/i
/** A text that is a name and nothing else: `DB_PASSWORD`, `--token`, and no sentence that holds one. */
const BARE_NAME = /^[\w$.:/-]+$/
/** The name of a settings file, as a `ConfigMap` gives it to a block. */
const YAML_NAME = /\.ya?ml$/i
/** A key at the beginning of a line, for a file that no parser reads. */
const LINE_KEY = /^\s*(?:-\s+)*(?:[\w$./-]+|"[^"]*"|'[^']*')\s*:(?=\s|$)/

/** One YAML text with where it begins in the source: a settings file, or one written inside another as a block. */
type YamlText = {
  text: string
  start: number
  /** Whether it is meant to be YAML: the file itself, or a block named like one. A script written as a block is not, and is no riddle when the parser refuses it. */
  isSettings: boolean
}

/** What is known of one YAML text while its secrets are looked for. */
type Reading = Omit<YamlText, 'isSettings'> & {
  /** Tells whether a part of the text names a secret. */
  holdsName: (node: Node) => boolean
  /** The nodes other places repeat with `*name`, by that name. */
  anchored: ReadonlyMap<string, readonly Node[]>
  /** The nodes that hold a value of a secret. */
  hidden: Set<Node>
}

/** Makes the test whether a name of a secret stands in a part of the source. Called by {@link yamlSecretRangesOf}. @param names - The names, in order. @example createNameTest([{ start: 4, end: 9 }])({ start: 0, end: 5 }) // => true */
function createNameTest(
  names: readonly TextRange[],
): (range: TextRange) => boolean {
  const starts = names.map(({ start }) => start)
  return ({ start, end }) => {
    const last = names[lineAt(starts, end - 1)]
    return last !== undefined && last.start >= start
  }
}

/** Gives the nodes that stand at a place: the node itself, or what `*name` repeats there. Called by {@link hideValue} and {@link isBareName}. */
const targetsOf = (node: Node, { anchored }: Reading): readonly Node[] =>
  isAlias(node) ? (anchored.get(node.source) ?? []) : [node]

/** Hides a value, with whatever it repeats from another place. Called by {@link hideSecretsOf}. */
function hideValue(value: unknown, reading: Reading): void {
  if (!isNode(value)) return
  for (const node of targetsOf(value, reading)) {
    if (reading.hidden.has(node)) continue
    reading.hidden.add(node)
    if (isCollection(node))
      visit(node, { Alias: (_key, alias) => hideValue(alias, reading) })
  }
}

/** Says whether a value is the name of a secret and nothing else, also one that is repeated. Called by {@link hideBeside} and {@link hideBehindFlags}. */
const isBareName = (value: unknown, reading: Reading): boolean =>
  isNode(value) &&
  targetsOf(value, reading).some(
    (node) =>
      isScalar(node) &&
      reading.holdsName(node) &&
      BARE_NAME.test(String(node.value)),
  )

/** Hides what stands beside a secret's name in the same item: `- name: DB_PASSWORD` with `value: …`. Called by {@link hideSecretsOf}. */
function hideBeside(item: YAMLMap, reading: Reading): void {
  const named = item.items.filter(
    ({ value }) => isScalar(value) && reading.holdsName(value),
  )
  const isNamed = item.items.some(({ value }) => isBareName(value, reading))
  if (named.length === 0 && !isNamed) return
  for (const { key, value } of item.items) {
    const word = isScalar(key) ? String(key.value) : ''
    const isValue = isNamed ? !DESCRIBING_KEY.test(word) : VALUE_KEY.test(word)
    // The name itself stays: it says what is hidden.
    if (isValue && !isBareName(value, reading)) hideValue(value, reading)
  }
}

/** Hides the item behind one that is an option named like a secret: `- --token` and below it its value. Called by {@link hideSecretsOf}. */
function hideBehindFlags({ items }: YAMLSeq, reading: Reading): void {
  items.forEach((item, index) => {
    const isFlag = isScalar(item) && String(item.value).startsWith('-')
    if (isFlag && isBareName(item, reading))
      hideValue(items[index + 1], reading)
  })
}

/** Hides the value of a key that names a secret. Called by {@link hideSecretsOf}. */
function hideBehindKey({ key, value }: Pair, reading: Reading): void {
  if (isNode(key) && reading.holdsName(key)) hideValue(value, reading)
}

/** Lists the texts written into this one as blocks that name a secret: a settings file inside a `ConfigMap` is read as one of its own. Called by {@link yamlSecretRangesOf}. */
function writtenInside(node: Node, reading: Reading): YamlText[] {
  const texts: YamlText[] = []
  visit(node, {
    Scalar: (_key, scalar, path) => {
      const isBlock =
        scalar.type === Scalar.BLOCK_LITERAL ||
        scalar.type === Scalar.BLOCK_FOLDED
      if (!isBlock || !scalar.range || !reading.holdsName(scalar)) return
      const [start, end] = scalar.range
      const first = reading.text.indexOf('\n', start) + 1
      const pair = path.at(-1)
      if (first > 0 && first < end)
        texts.push({
          text: reading.text.slice(first, end),
          start: reading.start + first,
          isSettings:
            isPair(pair) && isScalar(pair.key)
              ? YAML_NAME.test(String(pair.key.value))
              : false,
        })
    },
  })
  return texts
}

/** Finds every value of a secret in one tree. Called by {@link yamlSecretRangesOf}. */
function hideSecretsOf(root: Node, reading: Reading): void {
  visit(root, {
    Pair: (_key, pair) => hideBehindKey(pair, reading),
    Map: (_key, map) => hideBeside(map, reading),
    Seq: (_key, list) => hideBehindFlags(list, reading),
  })
}

/** Reads a text as YAML. Called by {@link yamlSecretRangesOf}. @returns The root of each document in it; `undefined` for a text that is none, as a template that is filled in first. @example rootsOf('a: [') // => undefined */
function rootsOf(text: string): Node[] | undefined {
  try {
    const documents = [
      ...parseAllDocuments(text, {
        logLevel: 'silent',
        prettyErrors: false,
        strict: false,
        uniqueKeys: false,
      }),
    ]
    return documents.some(({ errors }) => errors.length > 0)
      ? undefined
      : documents.flatMap(({ contents }) => contents ?? [])
  } catch {
    // Nested deeper than the parser's own stack.
    return undefined
  }
}

/** Lists the nodes that carry an anchor, by its name; a name used twice stands for each of them. Called by {@link yamlSecretRangesOf}. */
function anchoredIn(roots: readonly Node[]): Map<string, Node[]> {
  const anchored = new Map<string, Node[]>()
  for (const root of roots)
    visit(root, {
      Value: (_key, node) => {
        if (node.anchor)
          anchored.set(node.anchor, [
            ...(anchored.get(node.anchor) ?? []),
            node,
          ])
      },
    })
  return anchored
}

/** Lists what stands behind the key of every line, and the whole of a line without one. Called by {@link yamlSecretRangesOf} for a text that is no YAML: which of its values are secrets cannot be told. @example valuesByLine('a: {{ b }}', 0) // => [{ start: 2, end: 10 }] */
const valuesByLine = (text: string, start: number): TextRange[] =>
  linesOf({ start: 0, end: text.length }, text)
    .filter((line) => text[line.start] !== '#')
    .map((line) => {
      const key = LINE_KEY.exec(text.slice(line.start, line.end))
      return {
        start: start + line.start + (key?.[0].length ?? 0),
        end: start + line.end,
      }
    })

/** Splits a part of a text into its lines, each without its indentation; an empty one is left out. Called by {@link yamlSecretRangesOf} and {@link valuesByLine}, so every hidden line reads as one. @example linesOf({ start: 0, end: 5 }, 'a\n  b') // => [{ start: 0, end: 1 }, { start: 4, end: 5 }] */
function linesOf({ start, end }: TextRange, text: string): TextRange[] {
  const lines: TextRange[] = []
  let place = start
  for (const line of text.slice(start, end).split('\n')) {
    const indentation = line.length - line.trimStart().length
    if (line.trim() !== '')
      lines.push({ start: place + indentation, end: place + line.length })
    place += line.length + 1
  }
  return lines
}

/**
 * Finds the values that YAML gives to the name of a secret, wherever they stand: below its key, beside a `name:` that is the secret's, behind an option in a list, and where an anchor repeats one.
 *
 * Why a parser: a key can stand in quotes, a comment between a name and its value, a value in braces or behind `*name`, and each rule by the line let one of them out. A text that the parser refuses, such as a template that is filled in first, loses the values of all its lines: which of them are secrets cannot be told.
 * What stands on the line of the name itself is hidden by {@link secretLineRangesOf} in any case.
 * Called by {@link secretRangesOf} for a `.yml` or `.yaml` source that names a secret.
 *
 * @param source - The source's lines, joined by line feeds.
 * @param names - The names of secrets in it, in order.
 * @returns One range for each hidden line, from its first character to its end.
 * @example yamlSecretRangesOf('password: |\n  hunter2', [{ start: 0, end: 8 }]) // => [{ start: 10, end: 11 }, { start: 14, end: 21 }]
 */
export function yamlSecretRangesOf(
  source: string,
  names: readonly TextRange[],
): TextRange[] {
  const isNamed = createNameTest(names)
  const ranges: TextRange[] = []
  const texts: YamlText[] = [{ text: source, start: 0, isSettings: true }]
  for (const { text, start, isSettings } of texts) {
    const roots = rootsOf(text)
    if (!roots) {
      if (isSettings) ranges.push(...valuesByLine(text, start))
      continue
    }
    const reading: Reading = {
      text,
      start,
      anchored: anchoredIn(roots),
      hidden: new Set(),
      holdsName: ({ range }) =>
        !!range && isNamed({ start: start + range[0], end: start + range[1] }),
    }
    for (const root of roots) {
      hideSecretsOf(root, reading)
      texts.push(...writtenInside(root, reading))
    }
    for (const { range } of reading.hidden)
      if (range)
        ranges.push(
          ...linesOf(
            { start: start + range[0], end: start + range[1] },
            source,
          ),
        )
  }
  return ranges
}
