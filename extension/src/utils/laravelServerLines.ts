/** What stands before a line of PHP's web server: the process, once it has several workers, and the time. */
const SERVER_PREFIX =
  /^(?:\[\d+\] )?\[[A-Za-z]{3} [A-Za-z]{3} +\d+ [\d:]+ \d{4}\] /
/** What the server says for each connection after the browser's address, and what Laravel's own `server.php` says for each request. An answer that failed names its error behind a dash, and stays. */
const CONNECTION_REPORT =
  /^\S+:\d+ (?:Accepted|Clos(?:ing|ed)\b.*|\[\d{3}\]: [A-Z]+ \S*|\[[A-Z]+\] URI: .*)$/
/** What each worker says once it listens. */
const START_REPORT = /^PHP \S+ Development Server \(.*\) started$/

/** Whether a line is the web server's own report about a connection or its start. Called by {@link applicationLinesOf}. */
function isServerReport(line: string): boolean {
  const prefix = SERVER_PREFIX.exec(line)?.[0]
  if (prefix === undefined) return false
  const report = line.slice(prefix.length)
  return CONNECTION_REPORT.test(report) || START_REPORT.test(report)
}

/**
 * Leaves out what PHP's web server writes about its start and about each connection (`Accepted`, `Closing`, `[GET] URI: /login`); the rest is the application's.
 *
 * Why it exists: a page asks for dozens of files, and three lines for each would push the application's own words out of the last lines that a failure quotes.
 * Called by {@link LaravelServerOutput} for whole lines.
 * @param output - Whole lines, each with its line end.
 * @returns The lines that stay, with their line ends.
 * @example applicationLinesOf('[Mon Dec 28 00:22:51 2026] 127.0.0.1:52591 Accepted\nto stderr\n') // => 'to stderr\n'
 */
export function applicationLinesOf(output: string): string {
  return (output.match(/[^\n]*\n|[^\n]+$/g) ?? [])
    .filter((line) => !isServerReport(line.replace(/\r?\n$/, '')))
    .join('')
}

/**
 * Tells whether PHP's web server said that it listens. A second server on a taken port says "Failed to listen" instead and ends.
 * Called by {@link LaravelServerBase} with what PHP wrote so far.
 * @example saysServerStarted('[…] PHP 8.5.13 Development Server (http://127.0.0.1:52011) started\n') // => true
 */
export function saysServerStarted(output: string): boolean {
  return /PHP \S+ Development Server \(.*\) started/.test(output)
}
