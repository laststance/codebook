import { taskBoard } from './shared/taskBoard.mjs'

/** The button of an extension whose manifest names a popup: a press would open that popup, so the start is refused and no Chrome opens. */
export default {
  ...taskBoard,
  name: 'Task board and a button with a popup',
  surface: { kind: 'page', path: 'board.html' },
  clicks: [{ title: 'Press the button of Task board', kind: 'toolbar' }],
  stops: [
    {
      path: 'worker.js',
      at: 'await chrome.storage.local.set(',
      context: 'service-worker',
      afterClick: 1,
    },
  ],
  refused: 'popup',
  application: 'task-board',
}
