/** Says whether a list's entry is the one a step names by its `id` or `code`. @example isNamed({ id: 'rust-test' }, 'rust-test') // => true */
function isNamed(entry: unknown, step: string): boolean {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    (Reflect.get(entry, 'id') === step || Reflect.get(entry, 'code') === step)
  )
}

/** Takes one step into a value: a member by its own name, a list's entry by its place, its `id` or its `code`. @example stepInto([{ id: 'a' }], 'a') // => { id: 'a' } */
function stepInto(value: unknown, step: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  if (Object.hasOwn(value, step) && step !== 'length')
    return Reflect.get(value, step)
  return Array.isArray(value)
    ? value.find((entry) => isNamed(entry, step))
    : undefined
}

/**
 * Finds the member of a nested answer that an address names, step by step, so every part of a long help or of the status has an address of its own.
 * Called by {@link readHelpPage} and {@link readStatusResource}.
 * @param value - The whole answer.
 * @param path - The steps after its address.
 * @returns The member; `undefined` when a step names none.
 * @example
 * memberAt({ profiles: [{ id: 'rust-test', title: 'Rust test' }] }, ['profiles', 'rust-test', 'title']) // => 'Rust test'
 * memberAt({ limits: {} }, ['limit']) // => undefined
 */
export function memberAt(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>(stepInto, value)
}
