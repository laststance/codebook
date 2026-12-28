import { readFile } from 'node:fs/promises'

import {
  PHP_MEMORY_BLOCK_BYTES,
  PHP_READER_FREE_BYTES,
  PHP_READ_MAX_BYTES,
  PHP_READ_MAX_VALUES,
  PHP_READ_NAME_LIMIT_BYTES,
  PHP_READ_PAGE_MEMBERS,
  PHP_READ_TEXT_LIMIT_BYTES,
  PHP_SECRET_HOLDER_CLASSES,
  PHP_SUPERGLOBALS,
} from '../constants'
import type { PhpEvaluator } from '../phpDebugTypes'
import { PHP_READER_PATH } from '../phpReaderPath'
import {
  type PhpReadAnswer,
  phpReadAnswerSchema,
  type PhpReadRequest,
} from '../phpReaderSchemas'

/** Where the reader takes its question; it stands once in the file, in quotes. */
const QUESTION_PLACE = 'CODEBOOK_QUESTION'
/** What bounds every answer, whatever was asked. */
const BOUNDS = {
  page: PHP_READ_PAGE_MEMBERS,
  textBytes: PHP_READ_TEXT_LIMIT_BYTES,
  nameBytes: PHP_READ_NAME_LIMIT_BYTES,
  maxValues: PHP_READ_MAX_VALUES,
  maxBytes: PHP_READ_MAX_BYTES,
  superglobals: PHP_SUPERGLOBALS,
  secretHolders: PHP_SECRET_HOLDER_CLASSES,
}

/** The program's limit, what it has taken from the system, and what of that it uses. Short enough for PHP to answer near the limit. */
const MEMORY_QUESTION = String.raw`\ini_get('memory_limit').' '.\memory_get_usage(true).' '.\memory_get_usage()`
const BYTES_OF_UNIT: Readonly<Record<string, number>> = {
  '': 1,
  k: 1_024,
  m: 1_048_576,
  g: 1_073_741_824,
}

let reader: Promise<string> | undefined

/** How Xdebug begins its answer when an error leaves the evaluated code. */
const ERROR_LEFT_THE_READER = /error evaluating code/
/** Codebook's reader catches its own errors, so one that leaves it was thrown by the program: by its handler of a signal, which PHP runs between two steps of whatever runs. */
const SIGNAL_ARRIVED =
  'a signal of the program, such as an alarm, arrived during the pause, and the error that its handler threw ended the look and not the test'

/** The reader could not answer although the process still stands at the pause; the message is the end of a sentence that says what could not be read. */
export class PhpReaderFailure extends Error {}

/** Tells whether an answer is of the kind that was asked for. Called by {@link askPhpReader}. */
function answers<Kind extends PhpReadRequest['kind']>(
  answer: PhpReadAnswer,
  kind: Kind,
): answer is Extract<PhpReadAnswer, { kind: Kind }> {
  return answer.kind === kind
}

/** Tells whether PHP can read the reader without running into the program's memory limit. Called by {@link askPhpReader}. @param memory - The answer to {@link MEMORY_QUESTION}. @example hasRoomForReader('128M 2097152 412000') // => true */
function hasRoomForReader(memory: string): boolean {
  const [limit = '', taken, used] = memory.split(' ')
  const [, amount, unit = ''] = /^(-?\d+)([kmg]?)$/i.exec(limit) ?? []
  // A limit in a form that PHP alone understands counts as reached.
  const bytes = Number(amount ?? 0) * BYTES_OF_UNIT[unit.toLowerCase()]!
  return (
    bytes < 0 ||
    // PHP takes whole blocks: what is left below one of them helps nobody.
    bytes - Number(taken) >= PHP_MEMORY_BLOCK_BYTES ||
    Number(taken) - Number(used) >= PHP_READER_FREE_BYTES
  )
}

/** Parses what the program sent back. Called by {@link askPhpReader}. @throws {@link PhpReaderFailure} for what is no answer. */
function parsedAnswer(text: string): PhpReadAnswer {
  try {
    return phpReadAnswerSchema.parse(JSON.parse(text))
  } catch {
    throw new PhpReaderFailure("PHP gave no answer that Codebook's reader has")
  }
}

/** Evaluates one expression of Codebook's. Called by {@link askPhpReader}. @throws {@link PhpReaderFailure} when a signal of the program ended it. */
async function evaluated(
  evaluator: PhpEvaluator,
  expression: string,
): Promise<string> {
  try {
    return await evaluator.evaluate(expression)
  } catch (error) {
    if (error instanceof Error && ERROR_LEFT_THE_READER.test(error.message))
      throw new PhpReaderFailure(SIGNAL_ARRIVED)
    throw error
  }
}

/**
 * Asks Codebook's reader one question inside a paused PHP.
 *
 * Why it exists: the reader is the only thing ever evaluated in the program. The question goes into it as Base64, so nothing of a path can become code, and the answer comes out of a program Codebook does not control, so it is parsed before anything of it is used.
 * Called by {@link PhpValueReader} for each thing it shows.
 *
 * @param evaluator - The pause.
 * @param request - The question; the bounds, the names of the superglobals and the classes that only keep secrets are added here.
 * @returns The answer to it.
 * @throws {@link PhpReaderFailure} when the reader failed or answered another question, when a signal of the program ended the look, or when the program is so near its memory limit that a look would end it; the evaluator's own error when the process does not stand at this pause any more.
 * @example (await askPhpReader(evaluator, { kind: 'test' })).test // => { className: 'U2hvcA==', methodName: 'dGVzdFRvdGFs' }
 */
export async function askPhpReader<Kind extends PhpReadRequest['kind']>(
  evaluator: PhpEvaluator,
  request: Extract<PhpReadRequest, { kind: Kind }>,
): Promise<Extract<PhpReadAnswer, { kind: Kind }>> {
  if (!hasRoomForReader(await evaluated(evaluator, MEMORY_QUESTION)))
    throw new PhpReaderFailure(
      'the program has less than 1 MB left below its memory_limit, and a look would end it',
    )
  reader ??= readFile(PHP_READER_PATH, 'utf8')
  const question = Buffer.from(
    JSON.stringify({ ...request, ...BOUNDS }),
  ).toString('base64')
  const expression = (await reader).replace(QUESTION_PLACE, question)
  const answer = parsedAnswer(await evaluated(evaluator, expression))
  if (answer.kind === 'failed') throw new PhpReaderFailure(answer.message)
  if (!answers(answer, request.kind))
    throw new PhpReaderFailure('PHP answered another question')
  return answer
}
