import { StudyError } from '../errors'

/**
 * Gives the sentence for a Node lookup that failed in the setup of a chat.
 * Why it exists: the failure's own text can carry the program's output, so a setup says a fixed sentence; but one that asks for a Node is wrong for a Node that is only slow. Called by each setup.
 * @param error - What the lookup threw.
 * @param missing - The setup's sentence for a Node that is not there.
 * @returns The sentence to show.
 * @example nodeFailureSentenceOf(new Error('spawn node ENOENT'), 'Codebook found no Node.js …') // => 'Codebook found no Node.js …'
 */
export function nodeFailureSentenceOf(error: unknown, missing: string): string {
  return error instanceof StudyError ? error.message : missing
}
