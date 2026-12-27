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

import type { ZeroBasedColumn } from '../domainTypes'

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
/** A key at the beginning of a line without its indentation, behind the dashes of a list, for a text that no parser reads. */
const LINE_KEY = /^((?:-\s+)*)(?:[\w$./-]+|"[^"]*"|'[^']*')\s*:(?=\s|$)/
/** The first line of an item of a list, without its indentation. */
const ITEM_START = /^-(?:\s|$)/
/** What opens a value that may go on at any column, behind a tag or an anchor. */
const OPENED_VALUE = /^(?:[&!]\S*\s+)*(["'[{])(.*)$/
/** What closes each of them. */
const CLOSERS: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '[': ']',
  '{': '}',
}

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
function hideBeside({ items }: YAMLMap, reading: Reading): void {
  const names = items.filter(({ value }) => isBareName(value, reading))
  const isMentioned = items.some(
    ({ value }) => isScalar(value) && reading.holdsName(value),
  )
  if (names.length === 0 && !isMentioned) return
  for (const pair of items) {
    // The one name of the item stays; of two that read like names, one may be the value (`local-dev-password`), and the key alone decides.
    if (names.length === 1 && pair === names[0]) continue
    const word = isScalar(pair.key) ? String(pair.key.value) : ''
    if (names.length > 0 ? !DESCRIBING_KEY.test(word) : VALUE_KEY.test(word))
      hideValue(pair.value, reading)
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

/** What the lines below a key may still belong to, in a text that no parser reads. */
type OpenValue = {
  /** The column of the key: whatever stands deeper is a part of its value. */
  column: ZeroBasedColumn
  /** Whether nothing stands behind the key, so items at its own column belong to it. */
  takesItems: boolean
  /** The sign that ends the value, for one that may go on at any column. */
  closer: string | undefined
}

/** Says whether a line is a part of the value above it. Called by {@link valuesByLine}. @example isPartOf({ column: 0, takesItems: true, closer: undefined }, '- a', 0) // => true */
const isPartOf = (
  { column, takesItems, closer }: OpenValue,
  words: string,
  at: number,
): boolean =>
  closer !== undefined ||
  at > column ||
  (takesItems && at === column && ITEM_START.test(words))

/** Gives the sign a value still waits for at the end of its line. Called by {@link valuesByLine}. @example closerOf('"first') // => '"' */
function closerOf(value: string): string | undefined {
  const [, opener = '', rest = ''] = OPENED_VALUE.exec(value) ?? []
  const closer = CLOSERS[opener]
  return closer !== undefined && !rest.includes(closer) ? closer : undefined
}

/** What one line of a text that is no YAML hides, and what the lines below it may still belong to. */
type LineReading = {
  /** Where its hidden part begins; absent for a line that hides nothing. */
  hiddenFrom?: number
  open: OpenValue | undefined
}

/**
 * Reads one line of a text that is no YAML. Called by {@link valuesByLine} for each line in order.
 * @param words - The line without its indentation.
 * @param at - Its column.
 * @param open - What the lines above left open.
 * @param rules - Whether the text is a settings file, and whether the first characters of the line name a secret.
 * @returns What it hides, and what is open below it.
 * @example readLine('host: local', 0, undefined, { isSettings: true, namesSecret: () => false }) // => { hiddenFrom: 5, open: … }
 */
function readLine(
  words: string,
  at: number,
  open: OpenValue | undefined,
  rules: { isSettings: boolean; namesSecret: (length: number) => boolean },
): LineReading {
  if (open && isPartOf(open, words, at)) {
    const isClosed = open.closer !== undefined && words.includes(open.closer)
    return { hiddenFrom: 0, open: isClosed ? undefined : open }
  }
  // A comment further left ends no value.
  if (words.startsWith('#')) return { open }
  const key = LINE_KEY.exec(words)
  // Neither does the line of a template; a command of a script does.
  if (!key)
    return rules.isSettings ? { hiddenFrom: 0, open } : { open: undefined }
  const keyLength = key[0].length
  return {
    hiddenFrom: keyLength,
    open: openValueOf(words.slice(keyLength).trim(), at + key[1]!.length, {
      // Below a key of the file's own without a value stand other keys.
      isParent: rules.isSettings && !rules.namesSecret(keyLength),
    }),
  }
}

/**
 * Hides what may be a value in a text that is no YAML, line by line: what stands behind each key, and every line that may go on with it, a comment and a key among them, for nobody can tell them from the words of a block.
 * Of the file itself a line without a key goes whole, because a template decides what it means. Of a script, whose lines are commands, it stays.
 * Called by {@link yamlSecretRangesOf}.
 * @param text - The text.
 * @param namesSecret - Whether a part of it names a secret.
 * @param isSettings - Whether it is a settings file, and no script written inside one.
 * @returns The hidden parts, by their places in the text.
 * @example valuesByLine('a: {{ b }}', () => false, true) // => [{ start: 2, end: 10 }]
 */
function valuesByLine(
  text: string,
  namesSecret: (range: TextRange) => boolean,
  isSettings: boolean,
): TextRange[] {
  const hidden: TextRange[] = []
  let open: OpenValue | undefined
  for (const { start, end } of linesOf({ start: 0, end: text.length }, text)) {
    const at = start - (text.lastIndexOf('\n', start) + 1)
    const reading = readLine(text.slice(start, end), at, open, {
      isSettings,
      namesSecret: (length) => namesSecret({ start, end: start + length }),
    })
    open = reading.open
    if (reading.hiddenFrom !== undefined)
      hidden.push({ start: start + reading.hiddenFrom, end })
  }
  return hidden
}

/** Says what may still belong to a key's value on the lines below it. Called by {@link valuesByLine}. @returns `undefined` for a key that only holds other keys. @example openValueOf('|', 2, { isParent: true })?.column // => 2 */
const openValueOf = (
  written: string,
  column: ZeroBasedColumn,
  { isParent }: { isParent: boolean },
): OpenValue | undefined =>
  written === '' && isParent
    ? undefined
    : { column, takesItems: written === '', closer: closerOf(written) }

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
 * Why a parser: a key can stand in quotes, a comment between a name and its value, a value in braces or behind `*name`, and each rule by the line let one of them out. A text that the parser refuses, such as a template that is filled in first or a script that writes a settings file, loses whatever may be a value ({@link valuesByLine}): which of them are secrets cannot be told.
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
      const namesSecret = (range: TextRange): boolean =>
        isNamed({ start: start + range.start, end: start + range.end })
      ranges.push(
        ...valuesByLine(text, namesSecret, isSettings).map((range) => ({
          start: start + range.start,
          end: start + range.end,
        })),
      )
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
