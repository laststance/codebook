import {
  isAlias,
  isCollection,
  isNode,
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

import { isPlainlyNoSecret } from './isPlainlyNoSecret'
import type { TextRange } from './maskedSource'
import type { SecretNameRange } from './secretNamesIn'
import { lineAt } from './sourcePlaces'

/** A key beside a name that holds the value, in any item: `- name: DB_PASSWORD` and below it `value: …`. */
const VALUE_KEY = /^(?:value|default|content|data)$/i
/** The keys beside a secret's name that never hold its value; every other one may, whatever it is called. */
const DESCRIBING_KEY =
  /^(?:name|key|id|title|description|type|kind|user|username|role|namespace|version|apiVersion|required|optional|sensitive|in|if|uses|with|env|run|shell|needs|permissions|valueFrom)$/i
/** The keys whose value can be the name of a secret, given beside it. */
const NAME_KEY = /^(?:name|key|id|field|property|variable|env)$/i
/** The tokens of settings are secrets; `max_tokens` counts words. */
const TOKENS = /^tokens$/i
/** A text that is a name and nothing else: `DB_PASSWORD`, `--token`, and no sentence that holds one. */
const BARE_NAME = /^[\w$.:/-]+$/
/** A key at the beginning of a line without its indentation, behind the dashes of a list, for a text that no parser reads. */
const LINE_KEY = /^(?:-\s+)*(?:[\w$./-]+|"[^"]*"|'[^']*')\s*:(?=\s|$)/
/** The first line of an item of a list, without its indentation. */
const ITEM_START = /^-(?:\s|$)/
/** A line of a comment or of a template. */
const PASSED_LINE = /^(?:#|\{\{)/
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
type YamlText = { text: string; start: number }

/** What is known of one YAML text while its secrets are looked for. */
type Reading = YamlText & {
  /** Tells whether a part of the text names a secret. */
  holdsName: (node: Node) => boolean
  /** The nodes other places repeat with `*name`, by that name. */
  anchored: ReadonlyMap<string, readonly Node[]>
  /** The nodes that hold a value of a secret, those that only hold others among them. */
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
      visit(node, {
        // The keys below a secret's name stay, and what only describes the secret.
        Pair: (_key, { key }) =>
          isScalar(key) && DESCRIBING_KEY.test(String(key.value))
            ? visit.SKIP
            : undefined,
        Scalar: (key, scalar) => {
          if (key !== 'key') reading.hidden.add(scalar)
        },
        Alias: (_key, alias) => hideValue(alias, reading),
      })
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

/** The key of a pair as a word, empty for one that is no word. Called by {@link hideBeside}. */
const wordOf = ({ key }: Pair): string =>
  isScalar(key) ? String(key.value) : ''

/** Hides what stands beside a secret's name in the same item: `- name: DB_PASSWORD` with `value: …`. Called by {@link hideSecretsOf}. */
function hideBeside({ items }: YAMLMap, reading: Reading): void {
  const names = items.filter(
    (pair) => NAME_KEY.test(wordOf(pair)) && isBareName(pair.value, reading),
  )
  const isMentioned = items.some(
    ({ value }) => isScalar(value) && reading.holdsName(value),
  )
  // Beside a sentence that only speaks of a secret, `value` alone says that it holds one.
  const mayHold = names.length
    ? (word: string) => !DESCRIBING_KEY.test(word)
    : (word: string) => isMentioned && VALUE_KEY.test(word)
  for (const pair of items) {
    // The one name of the item stays; of two that read like names, one may be the value (`local-dev-password`), and the key alone decides.
    const isTheName = names.length === 1 && pair === names[0]
    if (!isTheName && mayHold(wordOf(pair))) hideValue(pair.value, reading)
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
    Scalar: (_key, scalar) => {
      const isBlock =
        scalar.type === Scalar.BLOCK_LITERAL ||
        scalar.type === Scalar.BLOCK_FOLDED
      if (!isBlock || !scalar.range || !reading.holdsName(scalar)) return
      const [start, end] = scalar.range
      const first = reading.text.indexOf('\n', start) + 1
      if (first > 0 && first < end)
        texts.push({
          text: reading.text.slice(first, end),
          start: reading.start + first,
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

/** What a template writes: `{{ .name }}`. */
const TEMPLATE_WORD = /\{\{[^{}\n]*\}\}/g

/** Takes a template's own words out of a text, sign for sign, so the YAML around them can be read: a line of nothing else becomes blank, and `{{ .name }}` inside a line a word. Called by {@link yamlSecretRangesOf}. @example withoutTemplate('a: {{ b }}') // => 'a: xxxxxxx' */
const withoutTemplate = (text: string): string =>
  text
    .split('\n')
    .map((line) => {
      const blank = line.replace(TEMPLATE_WORD, (word) =>
        ' '.repeat(word.length),
      )
      return blank.trim() === ''
        ? blank
        : line.replace(TEMPLATE_WORD, (word) => 'x'.repeat(word.length))
    })
    .join('\n')

/** The value of a secret that the next line may go on with, in a text that no parser reads. */
type OpenValue = {
  /** The column of its key: whatever stands deeper is a part of it. */
  column: ZeroBasedColumn
  /** Whether nothing stands behind the key, so items at its own column belong to it. */
  isEmpty: boolean
  /** The sign that ends it, for one that may go on at any column. */
  closer: string | undefined
}

/** Says whether a line is a part of the value above it. Called by {@link valuesByLine}. @example isPartOf({ column: 0, isEmpty: true, closer: undefined }, '- a', 0) // => true */
const isPartOf = (
  { column, isEmpty, closer }: OpenValue,
  words: string,
  at: number,
): boolean =>
  closer !== undefined ||
  at > column ||
  (isEmpty && at === column && ITEM_START.test(words))

/** The length of a line's key with its colon, 0 for a line without one. Called by {@link valuesByLine}. @example keyLengthOf('- name: a') // => 7 */
const keyLengthOf = (words: string): number =>
  LINE_KEY.exec(words)?.[0].length ?? 0

/** A value without the comment behind it, unless it stands in quote marks. Called by {@link valuesByLine}. @example withoutComment('plum # old') // => 'plum' */
const withoutComment = (value: string): string =>
  /^["']/.test(value) ? value : value.replace(/\s#.*$/, '').trimEnd()

/** Says what the lines below a key may still belong to. Called by {@link valuesByLine}. @param value - What stands behind the key on its line. @example openValueOf('"first', 0).closer // => '"' */
function openValueOf(value: string, column: ZeroBasedColumn): OpenValue {
  const [, opener = '', rest = ''] = OPENED_VALUE.exec(value) ?? []
  const closer = CLOSERS[opener]
  const isOpen = closer !== undefined && !rest.includes(closer)
  return {
    column,
    isEmpty: value === '',
    closer: isOpen ? closer : undefined,
  }
}

/**
 * Hides what the name of a secret may give in a text that is no YAML, line by line: what stands behind its key, and every line that may go on with it.
 * Called by {@link yamlSecretRangesOf}.
 * @param text - The text.
 * @param namesSecret - Whether a part of it names a secret.
 * @returns The hidden parts, by their places in the text.
 * @example valuesByLine('a: [\ntoken: plum', ({ start }) => start === 5) // => [{ start: 12, end: 16 }]
 */
function valuesByLine(
  text: string,
  namesSecret: (range: TextRange) => boolean,
): TextRange[] {
  const hidden: TextRange[] = []
  let open: OpenValue | undefined
  for (const line of linesOf({ start: 0, end: text.length }, text)) {
    const words = text.slice(line.start, line.end)
    const column = line.start - (text.lastIndexOf('\n', line.start) + 1)
    if (open && isPartOf(open, words, column)) {
      hidden.push(line)
      if (words.includes(open.closer ?? '\n')) open = undefined
      continue
    }
    // A comment and a line of the template further left end no value.
    if (PASSED_LINE.test(words)) continue
    open = undefined
    const key = keyLengthOf(words)
    if (!namesSecret({ start: line.start, end: line.start + key })) continue
    const value = words.slice(key).trim()
    const start = line.end - value.length
    hidden.push({ start, end: start + withoutComment(value).length })
    open = openValueOf(value, column)
  }
  return hidden.filter(
    ({ start, end }) =>
      !isPlainlyNoSecret(text.slice(start, end).replace(/,\s*$/, '')),
  )
}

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
 * Why a parser: a key can stand in quotes, a comment between a name and its value, a value in braces or behind `*name`, and each rule by the line let one of them out. A text that the parser refuses, such as a template that is filled in first or a script that writes a settings file, is read by its indentation ({@link valuesByLine}).
 * What is plainly no secret stays ({@link isPlainlyNoSecret}).
 * Called by {@link secretRangesOf} for a `.yml` or `.yaml` source that names a secret.
 *
 * @param source - The source's lines, joined by line feeds.
 * @param names - The names of secrets in it, in order.
 * @returns One range for each hidden line, from its first character to its end.
 * @example yamlSecretRangesOf('password: |\n  hunter2', [{ start: 0, end: 8 }]) // => [{ start: 10, end: 11 }, { start: 14, end: 21 }]
 */
export function yamlSecretRangesOf(
  source: string,
  names: readonly SecretNameRange[],
): TextRange[] {
  const isNamed = createNameTest(
    names.filter(
      ({ start, end, strength }) =>
        strength !== 'likely' || TOKENS.test(source.slice(start, end)),
    ),
  )
  const ranges: TextRange[] = []
  const texts: YamlText[] = [{ text: source, start: 0 }]
  for (const { text, start } of texts) {
    const roots = rootsOf(text) ?? rootsOf(withoutTemplate(text))
    if (!roots) {
      const namesSecret = (range: TextRange): boolean =>
        isNamed({ start: start + range.start, end: start + range.end })
      ranges.push(
        ...valuesByLine(text, namesSecret).map((range) => ({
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
    for (const { range, value } of [...reading.hidden].filter(isScalar)) {
      if (!range || isPlainlyNoSecret(String(value))) continue
      // The sign of a block, `|` or `>`, stands on the line of the key.
      const header = /^[|>][^\n]*\n/.exec(text.slice(range[0], range[1]))
      const first = range[0] + (header?.[0].length ?? 0)
      ranges.push(
        ...linesOf({ start: start + first, end: start + range[1] }, source),
      )
    }
  }
  return ranges
}
