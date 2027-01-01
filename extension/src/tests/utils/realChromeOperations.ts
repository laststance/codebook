import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import {
  OperationRefusal,
  prepareOperation,
  type OperationPort,
} from '../../configuredOperations'
import type { RepositoryOperation } from '../../repositoryConfigSchemas'
import type { PageSize } from '../../runtimeSupport/utils/pageMetricsOf'
import { configuredDomExpression } from '../../utils/configuredDomExpression'
import { configuredScrollExpression } from '../../utils/configuredScrollExpression'

import { NEVER_HELD } from './neverHeld'
import type { RealChromePage } from './realChromePage'

/** Reads a value out of the page. @example await readPage(page, 'window.scrollY') // => 0 */
export async function readPage(
  page: RealChromePage,
  expression: string,
): Promise<unknown> {
  const answer = await page.cdp.request('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  return answer.result.value
}

/** Builds the port a run gives the engine; its click step scrolls and reads the point with the run's own expressions. */
function portOf(page: RealChromePage, pageSize?: PageSize): OperationPort {
  return {
    ...(pageSize && { pageSize }),
    pageCdp: async () => page.cdp,
    origins: () => [page.origin],
    assertCurrent: (): void => {},
    millisecondsSinceNavigation: () => Number.POSITIVE_INFINITY,
    ...NEVER_HELD,
    isPagePaused: () => false,
    sleep: (delayMs): Promise<void> => delay(delayMs),
    readClickPoint: async (selector) => {
      await readPage(page, configuredScrollExpression(selector))
      const answer = await readPage(page, configuredDomExpression([], selector))
      assert.ok(typeof answer === 'object' && answer !== null)
      if (!('x' in answer && 'y' in answer))
        throw new Error(JSON.stringify(answer))
      return { x: Number(answer.x), y: Number(answer.y) }
    },
  }
}

/**
 * Sends one operation through the engine to a page in a real Chrome.
 * @param page - The fixture page.
 * @param operation - The declared operation.
 * @param learnerSecret - What the learner typed, for a `secret: "ask-learner"` text.
 * @param pageSize - The size that the run gave its page, which a refusal names.
 * @returns `sent`, or the refusal's code and message.
 * @example await sendOperation(page, { kind: 'text', title: 'Find', selector: '#find', text: 'milk' }) // => 'sent'
 */
export async function sendOperation(
  page: RealChromePage,
  operation: RepositoryOperation,
  learnerSecret?: string,
  pageSize?: PageSize,
): Promise<string> {
  try {
    const prepared = await prepareOperation(portOf(page, pageSize), {
      index: 1,
      total: 1,
      operation,
      learnerSecret,
    })
    await prepared.send({
      beforeInput: () => {},
      acknowledged: () => {},
      valueChecked: () => {},
    })
    return 'sent'
  } catch (error) {
    if (!(error instanceof OperationRefusal)) throw error
    return `${error.code}: ${error.message}`
  }
}
