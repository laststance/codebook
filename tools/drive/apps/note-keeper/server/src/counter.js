const { parentPort } = require('node:worker_threads')

// Counts in a thread of its own, as a server does with work that takes long.
parentPort.on('message', (notes) => parentPort.postMessage(notes.length))
