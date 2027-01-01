/**
 * Finds the first item that passes a check that reads the disk; one is checked after the other, and none after the first that passes.
 * Called by {@link chooseLibrary} and {@link findMovedProject}, whose lists have the best candidate in front.
 * @param items - The items in their order.
 * @param passes - The check.
 * @returns The item; `undefined` when none passes.
 * @example await firstWhere(libraries, ({ key }) => storage.holdsReplays(key))
 */
export async function firstWhere<Item>(
  items: readonly Item[],
  passes: (item: Item) => Promise<boolean>,
): Promise<Item | undefined> {
  for (const item of items) if (await passes(item)) return item
  return undefined
}
