/**
 * Takes the quotes away that stand around a whole value of an `.env` file.
 * Called by {@link isChoiceSetting} and {@link secretSettingValues}: `SESSION_DRIVER="database"` chooses the same driver as without its quotes.
 * @example withoutQuotes('"database"') // => 'database'
 * @example withoutQuotes("it's") // => "it's"
 */
export function withoutQuotes(value: string): string {
  return /^(["'`])(.*)\1$/s.exec(value)?.[2] ?? value
}
