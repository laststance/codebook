import type { PhpEvaluator, ShownPhpVariable } from '../../phpDebugTypes'
import { PhpValueReader } from '../../phpValueReader'

import type { XdebugFrame } from './phpAtStop'
import { phpMaskOf } from './phpMaskOf'

/** What a learner sees of a list: each row as `name = value`. */
export const rowsOf = (variables: readonly ShownPhpVariable[]): string[] =>
  variables.map(({ name, value }) => `${name} = ${value}`)

/** Opens a declared path and gives the rows below it. */
export async function rowsBelow(
  reader: PhpValueReader,
  path: string,
): Promise<string[]> {
  const inspection = await reader.at(path)
  if ('missing' in inspection) return [inspection.missing]
  return rowsOf((await inspection.variable.open?.()) ?? [])
}

/** The value of a declared path, or why there is none. */
export async function valueAt(
  reader: Pick<PhpValueReader, 'at'>,
  path: string,
): Promise<string> {
  const inspection = await reader.at(path)
  return 'missing' in inspection
    ? inspection.missing
    : inspection.variable.value
}

/** Several declared paths, each as `path = value`. */
export async function valuesAt(
  reader: Pick<PhpValueReader, 'at'>,
  paths: readonly string[],
): Promise<string[]> {
  const values = []
  for (const path of paths)
    values.push(`${path} = ${await valueAt(reader, path)}`)
  return values
}

/** Reads every frame of a pause as its name, its part of the Variables view and the rows in it, or the sentence that stands there instead. */
export async function framesOf(
  evaluator: PhpEvaluator,
  stack: readonly XdebugFrame[],
): Promise<string[][]> {
  const reader = new PhpValueReader(evaluator, { mask: phpMaskOf() })
  const frames = []
  for (const [level, { where }] of stack.entries()) {
    const [scope] = await reader.scopes(level)
    const rows = await scope!
      .read()
      .then(rowsOf, (error: Error) => [error.message])
    frames.push([
      where.replace(/\{closure.*/, '{closure}').replace(/\{fiber.*/, '{fiber}'),
      scope!.name,
      ...rows,
    ])
  }
  return frames
}
