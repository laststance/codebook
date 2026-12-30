import { nameOf } from './names.js'

const openedAt = Date.now()
const title = document.querySelector('#title')
const state = document.querySelector('#state')
const save = document.querySelector('#save')

/** Shows the page the learner is on, and whether it is saved already. */
async function show() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  title.textContent = nameOf(tab)
  save.disabled = false
  const answer = await fetch(
    `http://127.0.0.1:4230/links?title=${encodeURIComponent(nameOf(tab))}`,
  )
  const { isSaved } = await answer.json()
  state.textContent = isSaved ? 'Saved before' : 'Not saved yet'
  document.body.dataset.openedAt = String(openedAt)
}

save.addEventListener('click', async () => {
  const link = { title: title.textContent }
  const reply = await chrome.runtime.sendMessage({ kind: 'save', link })
  state.textContent = `Saved as number ${reply.count}`
})

document.querySelector('#quit').addEventListener('click', async () => {
  const answer = await fetch('http://127.0.0.1:4230/quit').catch(() => null)
  state.textContent = answer ? 'The server answered' : 'The server is gone'
})

void show()
