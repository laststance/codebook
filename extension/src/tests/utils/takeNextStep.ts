/**
 * Lets the fixture server whose work stands between its steps do the next one, and waits until it did.
 *
 * Why it exists: a server that waits some milliseconds between two lines races the test on a busy machine. The server answers once the step's text is written, so by the end of this turn of the event loop the text has arrived here too, whichever pipe it came through. Used by the tests of the runs whose answers hold values (`carriedValuesServer.ts`).
 * @param port - The fixture server's port.
 * @returns Settles once the step is done and what it printed was read; stands with a server that a debugger holds.
 * @example await takeNextStep(port) // the server printed its next line, or ended the answer that stood
 */
export async function takeNextStep(port: number): Promise<void> {
  const answered = await fetch(`http://127.0.0.1:${port}/next`)
  await answered.arrayBuffer()
  await new Promise((resolve) => setImmediate(resolve))
}
