// The manifest names no popup, so a press of the button comes here.
chrome.action.onClicked.addListener(async (tab) => {
  const { marks = [] } = await chrome.storage.local.get('marks')
  const mark = { number: marks.length + 1, title: tab.title, tabId: tab.id }
  await chrome.storage.local.set({ marks: [...marks, mark] })
  await chrome.action.setBadgeText({
    tabId: tab.id,
    text: String(mark.number),
  })
})
