const startedAt: number = Date.now()

type Link = { title: string }

chrome.runtime.onMessage.addListener((message, _sender, answer) => {
  if (message.kind !== 'save') return false
  void save(message.link).then(answer)
  return true
})

/** Sends a link to the server, with the time at which this worker started. */
async function save(link: Link): Promise<{ count: number }> {
  const response = await fetch('http://127.0.0.1:4230/links', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...link, startedAt }),
  })
  return response.json()
}
