import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

interface Note {
  text: string
}

const notes: Note[] = []

/** Lets a thread of its own count the notes. */
async function countOf(kept: Note[]): Promise<number> {
  const counter = new Worker(join(__dirname, 'counter.js'))
  counter.postMessage(kept)
  const [count] = await once(counter, 'message')
  await counter.terminate()
  return count
}

/** Counts the notes for GET, and keeps the one of a POST first. */
export async function answer(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  response.setHeader('Access-Control-Allow-Origin', '*')
  response.setHeader('Content-Type', 'application/json')
  if (request.method === 'POST') {
    let body = ''
    for await (const chunk of request) body += chunk
    const note: Note = JSON.parse(body)
    notes.push(note)
  }
  const count = await countOf(notes)
  response.end(JSON.stringify({ count }))
}
