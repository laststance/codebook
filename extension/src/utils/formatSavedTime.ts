/**
 * Words when a study was saved, short enough for a row of a side bar, in the editor's language and time zone; called by {@link learningLibraryModel} and {@link describeSavedReplay}.
 * @param savedAt - The saved time in ISO form.
 * @returns The date and the time to the minute.
 * @example formatSavedTime('2026-12-23T05:20:00.000Z') // => 'Dec 23, 2026, 2:20 PM' (in Tokyo, English)
 */
export function formatSavedTime(savedAt: string): string {
  return new Date(savedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}
