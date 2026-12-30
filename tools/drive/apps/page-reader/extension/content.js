/** Keeps a line to the service worker, and opens it anew as soon as Chrome ends the worker. */
function connect() {
  const line = chrome.runtime.connect({ name: document.title })
  line.onDisconnect.addListener(connect)
}

connect()
