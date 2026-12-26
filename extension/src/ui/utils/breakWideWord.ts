/**
 * Breaks a word that is wider than its place in a sequence diagram into lines that fit: between the parts of an identifier or a path (`fetch` / `Filtered` / `Invoices`), and between characters only where a part alone is still too wide; called by the Study pane's page for the names and labels of a diagram in a narrow pane, and self-contained because the page receives it as source text.
 * @param word - A word without spaces.
 * @param fits - Says whether a text fits on one line.
 * @returns The lines, which joined give the word again; a word that fits is one line.
 * @example
 * breakWideWord('fetchFilteredInvoices', (text) => text.length <= 13) // => ['fetchFiltered', 'Invoices']
 * breakWideWord('repository', (text) => text.length <= 6) // => ['reposi', 'tory']
 */
export function breakWideWord(
  word: string,
  fits: (text: string) => boolean,
): string[] {
  if (fits(word)) return [word]
  const parts = word.split(
    /(?<=[\p{Ll}\d])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=[-/._:@])/u,
  )
  const lines: string[] = []
  for (const piece of parts.flatMap((part) =>
    fits(part) ? [part] : Array.from(part),
  )) {
    const joined = (lines.at(-1) ?? '') + piece
    if (lines.length > 0 && fits(joined)) lines[lines.length - 1] = joined
    else lines.push(piece)
  }
  return lines
}
