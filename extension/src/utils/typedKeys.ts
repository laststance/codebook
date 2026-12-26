import { parsePressKey, type PressKeyEvent } from './pressKey'

/** One character of a text that is typed key by key: the key event a US keyboard sends for it, or none for a character no single key gives. */
type TypedKey = {
  readonly character: string
  readonly event?: PressKeyEvent
}

/** The spellings {@link parsePressKey} asks for where a character is not its own key name. */
const KEY_NAMES: Readonly<Record<string, string>> = {
  ' ': 'Space',
  '+': 'Plus',
}

/**
 * Splits a text into the characters a person sees, for a `text` operation that declares `typing`.
 * Called for the declaration's bounds, by the engine that types them, and wherever a pause says how much was typed, so all count the same.
 * @param text - The declared text.
 * @returns The characters; an emoji or a letter with a combining mark is one.
 * @example typedCharactersOf('né👍🏽') // => ['n', 'é', '👍🏽']
 */
export function typedCharactersOf(text: string): string[] {
  return [
    ...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text),
  ].map(({ segment }) => segment)
}

/**
 * Gives the key events that type a text, called by {@link typeKeyByKey}.
 * @param text - The declared text.
 * @returns One entry per character of {@link typedCharactersOf}; a character without `event` (`é`, `日`, an emoji) is inserted instead, because the US layout has no key for it.
 * @example typedKeysOf('A é')[0]?.event // => { type: 'keyDown', key: 'A', code: 'KeyA', modifiers: 8, text: 'A', … }
 */
export function typedKeysOf(text: string): TypedKey[] {
  return typedCharactersOf(text).map((character) => {
    const parsed = parsePressKey(KEY_NAMES[character] ?? character)
    return parsed.ok ? { character, event: parsed.event } : { character }
  })
}
