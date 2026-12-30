/** The pages that can be read, by their tab. */
const lines = new Map()

chrome.runtime.onConnect.addListener((line) => {
  const tabId = line.sender.tab.id
  lines.set(tabId, line)
  void chrome.action.setPopup({ tabId, popup: 'reader.html' })
})
