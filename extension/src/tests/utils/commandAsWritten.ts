import { amongShownElements } from '../../utils/amongShownElements'

/** What {@link amongShownElements} writes around the code it is given. */
const [OPENING = '', CLOSING = ''] =
  amongShownElements('\u0000').split('\u0000')

/** Gives page code as its author wrote it, without the document of shown elements the run put around it. */
function codeAsWritten(code: string): string {
  const start = code.indexOf(OPENING)
  const end = code.lastIndexOf(CLOSING)
  return start < 0 || end < start
    ? code
    : code.slice(start + OPENING.length, end)
}

/**
 * Gives a command's parameters with the page code as its builder wrote it.
 *
 * Why it exists: the stand-in pages of the run harnesses answer by comparing an expression with the one its builder makes, and the run sends it with a document of shown elements around it.
 * Called by the harnesses for every command the run sends to the page.
 * @param parameters - The parameters as the run sent them.
 * @returns The same parameters, with the bare `expression` or `functionDeclaration`.
 * @example commandAsWritten({ expression: amongShownElements('1') }) // => { expression: '1' }
 */
export function commandAsWritten<
  Parameters extends
    { expression?: string; functionDeclaration?: string } | undefined,
>(parameters: Parameters): Parameters {
  if (!parameters) return parameters
  const { expression, functionDeclaration } = parameters
  return {
    ...parameters,
    ...(expression !== undefined && { expression: codeAsWritten(expression) }),
    ...(functionDeclaration !== undefined && {
      functionDeclaration: codeAsWritten(functionDeclaration),
    }),
  }
}
