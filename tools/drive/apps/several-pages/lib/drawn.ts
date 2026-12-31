import { headers } from 'next/headers'

const holder = globalThis as { isBoardDrawn?: boolean }

/** Notes that a browser has drawn the board. */
export function noteDrawn(): void {
  holder.isBoardDrawn = true
}

/** Says for what the board was asked: `document` for a browser's page, `nothing` for a request without a browser. */
export async function askedFor(): Promise<string> {
  return (await headers()).get('sec-fetch-dest') ?? 'nothing'
}

/** Waits until a browser has drawn the board, at most a minute, so that what follows runs after it, whoever asked. A request without a browser goes on first: a run that shows its line shows the wrong request. */
export async function untilDrawn(): Promise<void> {
  const isBrowser = (await askedFor()) === 'document'
  for (let tick = 0; !holder.isBoardDrawn && tick < 600; tick += 1)
    await new Promise((resolve) => setTimeout(resolve, 100))
  if (isBrowser) await new Promise((resolve) => setTimeout(resolve, 1_000))
}
