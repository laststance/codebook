import type { PhpPathStep } from '../phpReaderSchemas'

import { isPhpInteger } from './isPhpInteger'

/** A name of PHP, which takes every character beyond ASCII for a letter. */
const NAME = String.raw`[\w\u{80}-\u{10ffff}]+`
/** One step of a declared path: `$name`, `->name`, `[0]` or `['key']`. */
const STEP = new RegExp(
  String.raw`\$(?<variable>${NAME})|->(?<property>${NAME})|\[(?<index>-?\d+)\]|\['(?<key>(?:[^'\\]|\\['\\])*)'\]`,
  'uy',
)

/** Names travel as bytes, as PHP keeps them. */
const packed = (name: string): string => Buffer.from(name).toString('base64')

/** Gives the one step a match of {@link STEP} holds, an element as PHP itself reads it: `['1']` is `[1]`. Called by {@link phpPathSteps}. */
function stepOf(groups: Readonly<Record<string, string | undefined>>) {
  const { variable, property, index } = groups
  if (variable !== undefined)
    return { kind: 'variable', name: packed(variable) } as const
  if (property !== undefined)
    return { kind: 'property', name: packed(property) } as const
  const key = index ?? groups.key!.replace(/\\(['\\])/g, '$1')
  const position = isPhpInteger(key) ? Number(key) : Number.NaN
  // PHP reads the digits of a key as the number they name, so one that JavaScript cannot hold exactly goes as its digits.
  return Number.isSafeInteger(position)
    ? ({ kind: 'index', index: position } as const)
    : ({ kind: 'key', name: packed(key) } as const)
}

/**
 * Cuts a declared path into the texts of its steps.
 * Called by {@link PhpValueReader} to name another path to the same value.
 * @param path - A path that {@link phpPathSteps} takes.
 * @returns The text of each step; joined they are the path.
 * @example phpPathTexts("$order->tags['a']") // => ['$order', '->tags', "['a']"]
 */
export const phpPathTexts = (path: string): string[] =>
  Array.from(path.matchAll(new RegExp(STEP, 'gu')), ([text]) => text)

/**
 * Cuts a declared path into the steps the reader walks, so no part of a path is ever PHP code.
 * Called by {@link PhpValueReader} for each path of a declaration.
 * @param path - A path that `phpTestConfigSchema` accepted.
 * @returns The steps, the variable first.
 * @throws For a text that is no such path; nothing is read then.
 * @example phpPathSteps("$data['title']") // => [{ kind: 'variable', name: 'ZGF0YQ==' }, { kind: 'key', name: 'dGl0bGU=' }]
 */
export function phpPathSteps(path: string): PhpPathStep[] {
  const steps: PhpPathStep[] = []
  STEP.lastIndex = 0
  while (STEP.lastIndex < path.length) {
    const groups = STEP.exec(path)?.groups
    // Only the first step is a variable, and it is always one.
    if (!groups || (groups.variable !== undefined) !== (steps.length === 0))
      throw new Error(`No path of a PHP value: ${path}`)
    steps.push(stepOf(groups))
  }
  return steps
}
