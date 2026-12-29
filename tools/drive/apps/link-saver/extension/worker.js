import { headersFor } from './request.js'

const startedAt = Date.now()

chrome.runtime.onInstalled.addListener(async () => {
  const order = ['Bread', 'Milk', 'Tea']
  await chrome.storage.local.set({ order })
})

chrome.runtime.onMessage.addListener((message, sender, answer) => {
  if (message.kind !== 'save') return false
  void save(message.link).then(answer)
  return true
})

/** Sends a link to the server with the learner's token. */
async function save(link) {
  const { token } = await chrome.storage.local.get('token')
  const response = await fetch('http://127.0.0.1:4230/links', {
    method: 'POST',
    headers: headersFor(token),
    body: JSON.stringify({ ...link, startedAt }),
  })
  const reply = await response.json()
  return reply
}

// Reached by the button when no popup is set.
chrome.action.onClicked.addListener(async (tab) => {
  const from = tab.title
  await chrome.storage.local.set({ openedFrom: from })
  await chrome.tabs.create({ url: 'list.html' })
})
