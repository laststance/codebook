import type { NodeOptionsDeclaration } from '../nodeOptionsSchema'

/**
 * Writes declared Node options as the words of a command, as the project's own script would: flags, then conditions, then imports.
 * Why it exists: the confirmation dialog, the start's event, the test run's manifest and the replay row must all name the same options in the same words. Called by each of them and by {@link resolveNodeOptions}.
 * @param nodeOptions - The declaration, if any.
 * @returns One word per option; empty without a declaration.
 * @example nodeOptionWords({ imports: ['remix/node-tsx'], conditions: ['development'] }) // => ['--conditions=development', '--import=remix/node-tsx']
 */
export function nodeOptionWords(
  nodeOptions: NodeOptionsDeclaration | undefined,
): string[] {
  return [
    ...(nodeOptions?.flags ?? []),
    ...(nodeOptions?.conditions ?? []).map((name) => `--conditions=${name}`),
    ...(nodeOptions?.imports ?? []).map((module) => `--import=${module}`),
  ]
}
