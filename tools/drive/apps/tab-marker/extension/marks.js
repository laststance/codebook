const list = document.querySelector('#marks')
const state = document.querySelector('#state')

/** Shows the marks when the service worker has stored a new one, and says whether it is for this very tab. */
chrome.storage.onChanged.addListener(async ({ marks }) => {
  const mark = marks.newValue.at(-1)
  const here = await chrome.tabs.getCurrent()
  const row = document.createElement('li')
  row.textContent = `${mark.number}: ${mark.title}`
  list.append(row)
  const which = mark.tabId === here.id ? 'This tab' : 'Another tab'
  state.textContent = `${which} has mark ${mark.number}`
})
