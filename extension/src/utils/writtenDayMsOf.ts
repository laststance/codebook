/**
 * Reads the day that a manifest's `generated.at` names, as it is written there: the page shows those ten characters, and a view that counted in the learner's time zone would name the day before or after.
 * Called by {@link readDeepWikiManifest}.
 * @param generatedAt - The value, of any type.
 * @returns The beginning of that day on this computer, in epoch milliseconds; `undefined` for a value that begins with no date.
 * @example new Date(writtenDayMsOf('2026-03-01T23:30:00Z') ?? 0).getDate() // => 1, in every time zone
 */
export function writtenDayMsOf(generatedAt: unknown): number | undefined {
  const [, year, month, day] =
    typeof generatedAt === 'string'
      ? (/^(\d{4})-(\d{2})-(\d{2})/.exec(generatedAt) ?? [])
      : []
  return year === undefined
    ? undefined
    : new Date(Number(year), Number(month) - 1, Number(day)).getTime()
}
