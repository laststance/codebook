chrome.runtime.onMessage.addListener((message, _sender, answer) => {
  if (message.kind !== 'keep') return false
  void keep(message.tasks).then(answer)
  return true
})

/** Stores the tasks in the order that the page sent. */
async function keep(tasks) {
  await chrome.storage.local.set({ tasks })
  return { tasks }
}
