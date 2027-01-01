/**
 * Whose request the server answers, as far as its headers tell:
 * - `codebook`: one that Codebook sent itself to have the page built
 * - `other`: one that Codebook did not send, so the page's own
 * - `unnamed`: the project's proxy or middleware wrote the headers anew and left out who sent it
 */
export type RequestSender = 'codebook' | 'other' | 'unnamed'

/** The three words, in the quotes that the adapter prints. */
const SENDER_ANSWER = /^(['"`]?)(codebook|other|unnamed)\1$/

/**
 * Reads the answer of {@link REQUEST_SENDER_EXPRESSION} or {@link PAGES_REQUEST_SENDER_EXPRESSION} (a DAP `evaluate` result).
 *
 * Why it exists: Codebook gives its own first request up once the page's status is there, and the server goes on with what it still draws, for the same route as the page that the browser asks for next. Only the request tells the two apart.
 * Called at a pause of the entry load and of every operation after it, on both bundlers: the rest of that request can come as late as its data does.
 * @param answer - The result's text; `undefined` when no answer came.
 * @returns The sender; `undefined` where the server answers no request, such as a file it loads before it, and when nothing was read.
 * @example
 * requestSenderOf("'codebook'") // => 'codebook'
 * requestSenderOf('undefined')  // => undefined
 */
export const requestSenderOf = (
  answer: string | undefined,
): RequestSender | undefined =>
  SENDER_ANSWER.exec(answer?.trim() ?? '')?.[2] as RequestSender | undefined
