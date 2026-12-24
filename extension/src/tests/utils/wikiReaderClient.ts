import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import type { WikiTurnView } from '../../utils/wikiTurnView'
import type { WikiConversationAnswer } from '../../wikiConversationRoutes'

/** The requests a Wiki's page sends to its reader, for tests that ask without a page. */
type WikiReaderClient = {
  /** Posts to a route of the conversation as the reader's own page does. */
  post(
    route: 'api/ask' | 'api/stop' | 'api/clear',
    body: object,
  ): Promise<{ status: number; body: { turn?: number; error?: string } }>
  /** Reads the conversation, waiting for a change after a revision while a question runs. */
  read(after?: number): Promise<WikiConversationAnswer>
  /** Waits until no question runs. @returns The conversation then. @throws When one still runs after the budget. */
  settled(): Promise<WikiConversationAnswer>
  /** Asks a question and waits until its turn ended. @throws When the reader refuses the question. */
  ask(question: string): Promise<WikiTurnView>
}

/**
 * Talks to a started Wiki reader as its page does.
 * @param readerUrl - The reader's address.
 * @param settleBudgetMs - How long {@link WikiReaderClient.settled} waits before it fails with what it waited for.
 * @returns The requests.
 * @example const turn = await wikiReaderClient(reader.url).ask('Where is it?')
 */
export function wikiReaderClient(
  readerUrl: string,
  settleBudgetMs = 10_000,
): WikiReaderClient {
  const client: WikiReaderClient = {
    async post(route, body) {
      const response = await fetch(new URL(route, readerUrl), {
        method: 'POST',
        headers: {
          Origin: new URL(readerUrl).origin,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      return { status: response.status, body: await response.json() }
    },
    async read(after = -1) {
      const response = await fetch(
        new URL(`api/conversation?after=${after}`, readerUrl),
      )
      if (!response.ok)
        throw new Error(`The reader answered ${response.status}.`)
      return response.json()
    },
    async settled() {
      return waitUntil(
        async () => {
          const conversation = await client.read()
          const isRunning = conversation.turns.some(
            ({ state }) => state === 'running',
          )
          return isRunning ? undefined : conversation
        },
        'the Wiki conversation to have no running question',
        settleBudgetMs,
      )
    },
    async ask(question) {
      const { status, body } = await client.post('api/ask', { question })
      if (status !== 202)
        throw new Error(`The reader answered ${status}: ${body.error}`)
      const { turns } = await client.settled()
      const turn = turns.find(({ id }) => id === body.turn)
      if (!turn) throw new Error('The reader holds no turn for the question.')
      return turn
    },
  }
  return client
}
