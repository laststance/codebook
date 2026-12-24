import { isQuotedSecretName } from './isQuotedSecretName'
import { plainLldbName } from './plainLldbName'
import { findSecretSiblingIndexes } from './secretShapes'

/** A Rust field name that gives a position, not a meaning: a tuple's field as the Rust formatters name it (`0`) or as the debug information does (`__0`), and a sequence's element (`[0]`). */
const RUST_POSITION_NAME = /^(?:(?:__)?\d+|\[\d+\])$/

/**
 * Finds the fields of one Rust value, or the locals of one scope, whose value a neighbour names as a secret.
 * Why: a Rust tuple or sequence carries meaning by position, so `("password", "hunter2")` opened into `0` and `1` names its secret only through the field beside it; the struct rule of {@link findSecretSiblingIndexes} (`value` beside a `name` or `key` that holds a secret name) applies as well. Called by the stop's facts ({@link inspectRustVariables}) for each list a declared path walks and by {@link buildRustStopSnapshot} for each list it records, so a field the facts mask is masked in the saved snapshot by construction. The JavaScript profiles keep {@link findSecretSiblingIndexes} alone.
 * @param variables - The fields or locals in the debugger's order: each name and value.
 * @returns The positions to mask: those of {@link findSecretSiblingIndexes}, and every positional field (`0`, `__0`, `[0]`) beside a positional field that holds a quoted secret name ({@link isQuotedSecretName}); a field holding a secret name stays readable unless another such field is beside it.
 * @example
 * findRustSecretSiblingIndexes([{ name: '0', value: '"password"' }, { name: '1', value: '"hunter2"' }]) // => Set { 1 }
 * findRustSecretSiblingIndexes([{ name: '[0]', value: '"password"' }, { name: '[1]', value: '"hunter2"' }, { name: '[2]', value: '"x"' }]) // => Set { 1, 2 }
 * findRustSecretSiblingIndexes([{ name: '0', value: '"user"' }, { name: '1', value: '"ada"' }]) // => Set {}
 */
export function findRustSecretSiblingIndexes(
  variables: ReadonlyArray<{ name: string; value: string }>,
): Set<number> {
  // Judged by the listed names and by the source's: `name @ Login.swift:3` is still a `name` beside its `value`.
  const masked = new Set([
    ...findSecretSiblingIndexes(variables),
    ...findSecretSiblingIndexes(
      variables.map(({ name, value }) => ({
        name: plainLldbName(name).name,
        value,
      })),
    ),
  ])
  const positional = variables.flatMap((variable, index) =>
    RUST_POSITION_NAME.test(variable.name)
      ? [{ index, namesASecret: isQuotedSecretName(variable.value) }]
      : [],
  )
  const secretNamed = positional.filter((field) => field.namesASecret)
  // Every other positional field may be the named secret's value: which one it is, the position alone does not say.
  for (const { index } of positional)
    if (secretNamed.some((named) => named.index !== index)) masked.add(index)
  return masked
}
