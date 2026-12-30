import { Worker } from 'node:worker_threads'

import type { Order } from './orders'

/** What the thread runs: it adds the counts and says the sum. */
const ADDS_COUNTS = `
const { parentPort, workerData } = require('node:worker_threads')
parentPort.postMessage(workerData.reduce((sum, { count }) => sum + count, 0))`

/** Adds the counts of the orders in a worker thread, as a server does with work that takes long. */
export function totalInThread(orders: Order[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(ADDS_COUNTS, { eval: true, workerData: orders })
    thread.once('message', resolve)
    thread.once('error', reject)
  })
}
