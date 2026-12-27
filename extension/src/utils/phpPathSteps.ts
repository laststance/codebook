import type { PhpPathStep } from '../phpReaderSchemas'

/** A name of PHP, which takes every character beyond ASCII for a letter. */
const NAME = String.raw`[\w\u{80}-\u{10ffff}]+`
/** One step of a declared path: `$name`, `->name`, `[0]` or `['key']`. */
const STEP = new RegExp(
  String.raw`\$(?<variable>${NAME})|->(?<property>${NAME})|\[(?<index>-?\d+)\]|\['(?<key>(?:[^'\\]|\\['\\])*)'\]`,
  'uy',
)

/** Names travel as bytes, as PHP keeps them. */
const packed = (name: string): string => Buffer.from(name).toString('base64')

/** Gives the one step a match of {@link STEP} holds. Called by {@link phpPathSteps}. */
function stepOf(groups: Readonly<Record<string, string | undefined>>) {
  const { variable, property, index, key } = groups
  if (variable !== undefined)
    return { kind: 'variable', name: packed(variable) } as const
  if (property !== undefined)
    return { kind: 'property', name: packed(property) } as const
  if (key !== undefined)
    return {
      kind: 'key',
      name: packed(key.replace(/\\(['\\])/g, '$1')),
    } as const
  const position = Number(index)
  // PHP reads the digits of a key as the number they name, so one that JavaScript cannot hold exactly goes as its digits.
  return Number.isSafeInteger(position)
    ? ({ kind: 'index', index: position } as const)
    : ({ kind: 'key', name: packed(index!) } as const)
}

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
