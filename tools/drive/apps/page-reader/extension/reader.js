const heading = document.querySelector('#title')
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
heading.textContent = `Reading: ${tab.title}`
