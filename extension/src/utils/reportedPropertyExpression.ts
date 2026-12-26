import { REPOSITORY_LITERAL_LIMIT_CHARS } from '../constants'

/**
 * Builds the expression that reads a path through the data properties each object reports for itself (`Object.getOwnPropertyDescriptor`), without calling a getter or a proxy's `get` trap.
 *
 * Why it exists: a value of a reactive proxy (a Vue or MobX array, an Immer draft) is refused as a possible side effect, because its `get` trap records who reads it, yet the proxy names the same property and value when it is asked for the property itself. The debugger evaluates the expression under the same side-effect check, so a proxy whose own answer runs such code (a Solid store) stays unavailable. The object behind the proxy (`[[Target]]`) is never read instead: a library may put an empty array there while its proxy shows two entries. Called by {@link inspectConfiguredValues} after the plain read was refused.
 *
 * @param path - The path to read, with at least one member (`todos.length`).
 * @param mode - `value` for the value, `type` for its `typeof`.
 * @returns The expression; it answers a bounded primitive (or its type), and `undefined` for an accessor, a missing property, a function's property, an object or an unbounded value.
 * @example reportedPropertyExpression('todos.length', 'value') // evaluates to 4 for an Immer draft of four entries
 */
export function reportedPropertyExpression(
  path: string,
  mode: 'value' | 'type',
): string {
  const [name, ...members] = path.split('.')
  return `(${readReportedProperty.toString()})(${name},${JSON.stringify(members)},${JSON.stringify(mode)},${REPOSITORY_LITERAL_LIMIT_CHARS})`
}

/**
 * Walks the reported data properties inside the paused program; serialized with `toString()` by {@link reportedPropertyExpression}, so it calls nothing of this module.
 * A function's own `length` and `name` say nothing about a proxy over a placeholder function (an RPC client), so the walk ends there.
 * @param root - The value of the path's first name.
 * @param members - The member names after it.
 * @param mode - Whether the value or its type is asked for.
 * @param limit - The longest text the value may be.
 * @returns The bounded primitive or its type; `undefined` when a step reports no data property.
 */
function readReportedProperty(
  root: unknown,
  members: string[],
  mode: string,
  limit: number,
): unknown {
  const isBounded = (value: unknown): boolean =>
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && value - value === 0) ||
    (typeof value === 'string' && value.length <= limit)
  const isObject = (value: unknown): value is object =>
    typeof value === 'object' && value !== null
  // An accessor's descriptor holds no `value`, so the walk ends there as it does at a missing property.
  const walk = (): unknown => {
    let current = root
    for (let index = 0; index < members.length; index++) {
      if (!isObject(current)) return undefined
      current = Object.getOwnPropertyDescriptor(current, members[index]!)?.value
    }
    return current
  }
  const reached = walk()
  if (!isBounded(reached)) return undefined
  return mode === 'type' ? typeof reached : reached
}
