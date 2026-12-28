/** What can stand in a text that quotes a database: its number of the failure, the statement, or the row, each also where a page puts no blank before it. A text that only names a file `shop.sql:` counts too: nobody can tell the two apart in every page. */
const OF_DATABASE = /SQLSTATE\[|SQL\s*:|DETAIL\s*:/i

/** The line that says what failed, up to any sign that ends a line: the database's own, Laravel's for a file of SQLite that is not there, or PHP's for a database whose driver it lacks. */
const FAILURE =
  /(?:SQLSTATE\[|Database file at path \[|could not find driver).*/

/** What values of the request follow: Laravel's words before the statement, whatever stands around it, `(SQL: …)` up to Laravel 9 and `(Connection: …, SQL: …)` since; and PostgreSQL's before the row. */
const BEFORE_VALUES = /SQL\s*:|DETAIL\s*:/i

/** The number of the failure; it holds no value of the request. */
const DATABASE_STATE = /SQLSTATE\[\w{1,5}\]/

/** Tells whether a text can quote a database, so that values of the request can stand in it. Called by {@link exceptionWordsOf} for a text that a page's elements part. @example quotesDatabase('SQLSTATE[HY000]: no such table: orders') // => true */
export function quotesDatabase(text: string): boolean {
  return OF_DATABASE.test(text)
}

/** Gives what stands in front of the first word that values of the request follow: behind it a value can read like the database's own words. Called by {@link databaseStateOf} and {@link withoutQueryValues}. */
function beforeValuesOf(text: string): string {
  return text.split(BEFORE_VALUES)[0] ?? ''
}

/** Gives the number of a database's failure alone. Called by {@link exceptionWordsOf} where a page parts the message, so that the row can stand anywhere. @returns Nothing for a text without one in front of its values. @example databaseStateOf('Failed: SQLSTATE[23502]: …') // => 'SQLSTATE[23502]' */
export function databaseStateOf(text: string): string {
  return DATABASE_STATE.exec(beforeValuesOf(text))?.[0] ?? ''
}

/**
 * Gives what may be told of an exception's message, with the run's secrets hidden.
 *
 * Why it exists: in a database's error Laravel fills the values of the request in: the number of the learner's session, the hash of a password; and the database quotes the row. So of such a message only the line is told that says what failed, up to the first word that values can follow. What stands around it is left out, whatever it is.
 * Called by {@link askLaravelEntryPage} and {@link exceptionWordsOf} for a message as the application wrote it, with its line breaks and nothing hidden yet: a hidden text could take one of the words with it.
 * @param message - The exception's message.
 * @param mask - Hides the run's secrets.
 * @returns A message that quotes no database whole. Else its line about the failure, also where that quotes a value of its own; the number of the failure alone when a secret begins or ends in that line and goes on outside of it; nothing when no such line is there.
 * @example withoutQueryValues('SQLSTATE[HY000]: no such table: orders (Connection: sqlite, SQL: select * from "orders" where "id" = 7)', mask) // => 'SQLSTATE[HY000]: no such table: orders (Connection: sqlite)'
 */
export function withoutQueryValues(
  message: string,
  mask: (text: string) => string,
): string {
  if (!quotesDatabase(message)) return mask(message)
  const failure = FAILURE.exec(beforeValuesOf(message))
  if (!failure) return ''
  const [told] = failure
  const parts = [
    message.slice(0, failure.index),
    told,
    message.slice(failure.index + told.length),
  ].map(mask)
  // The half of a secret looks like none, so the parts have to read as the whole does.
  if (parts.join('') !== mask(message)) return databaseStateOf(message)
  // The bracket that the statement stood in, or the comma before it, says nothing any more.
  const words = parts[1]!
    .trimEnd()
    .replace(/[([,]$/, '')
    .trimEnd()
  return words.lastIndexOf('(') > words.lastIndexOf(')') ? `${words})` : words
}
