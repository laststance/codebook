type Kept = { count: number }

const SERVER = 'http://127.0.0.1:4240'
const element = (id: string) => document.querySelector<HTMLElement>(`#${id}`)!

/** Asks the server how many notes there are, now and every second. */
async function show(): Promise<void> {
  const response = await fetch(`${SERVER}/notes`)
  const { count }: Kept = await response.json()
  element('count').textContent = String(count)
}

/** Sends the note and tells the service worker how many there are now. */
async function keep(): Promise<void> {
  const text = document.querySelector<HTMLInputElement>('#note')!.value
  const response = await fetch(`${SERVER}/notes`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  })
  const { count }: Kept = await response.json()
  element('state').textContent = `Kept as number ${count}`
  void chrome.runtime.sendMessage({ kind: 'kept', count })
}

element('keep').addEventListener('click', () => void keep())
void show()
setInterval(() => void show(), 1_000)
