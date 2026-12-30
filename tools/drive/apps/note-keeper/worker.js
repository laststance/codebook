// Runs as it stands: only the popup is built.
chrome.runtime.onMessage.addListener((message) => {
  if (message.kind !== 'kept') return
  const last = message.count
  void chrome.storage.local.set({ last })
})
