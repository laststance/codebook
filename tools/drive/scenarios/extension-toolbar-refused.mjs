import { taskBoard } from './shared/taskBoard.mjs'

/** The button of an extension that opens a popup: a press would open that popup and tell the extension nothing, so it is refused as it is asked for, and the run is still ready. */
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
  pauses: [],
  refusedAction:
    'Operation 1 (Press the button of Task board) was not sent: the button opens a popup here, and a press does not tell the extension.',
  missed: [{ stop: 1, reason: 'operation-not-performed' }],
  application: 'task-board',
}
