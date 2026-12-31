// The extension has no page and no content script of its own: the press alone lets it into the page.
chrome.action.onClicked.addListener(async (tab) => {
  const target = { tabId: tab.id }
  await chrome.scripting.insertCSS({
    target,
    css: 'body { background: gold }',
  })
  await chrome.scripting.executeScript({ target, files: ['mark.js'] })
})
