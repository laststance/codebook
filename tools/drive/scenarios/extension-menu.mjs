import { taskBoard } from './shared/taskBoard.mjs'

/** A right click opens the menu that the list itself draws, and an entry of that menu takes the task away. */
export default {
  ...taskBoard,
  name: 'Task board and its own menu',
  clicks: [
    {
      title: 'Right click on Sweep',
      kind: 'contextmenu',
      selector: '#task-sweep',
    },
    { title: 'Choose Remove', selector: '#remove' },
  ],
  stops: [
    { path: 'tasks.js', at: 'chosen = taskOf(', context: 'page' },
    {
      path: 'worker.js',
      at: 'await chrome.storage.local.set(',
      context: 'service-worker',
      afterClick: 2,
    },
  ],
  pauses: [
    { stop: 1, after: 1 },
    { stop: 2, after: 2 },
  ],
  sent: [],
  operations: [
    {
      kind: 'contextmenu',
      title: 'Right click on Sweep',
      outcome: 'done',
      stops: [1],
    },
    { kind: 'click', title: 'Choose Remove', outcome: 'done', stops: [2] },
  ],
  kept: {
    missing: [],
    events: ['operation', 'stop', 'operation', 'stop', 'result'],
  },
  before: [
    { name: 'Water' },
    { name: 'Sweep', isFixed: true },
    { name: 'Cook' },
  ],
  after: [{ name: 'Water' }, { name: 'Cook' }],
  application: 'task-board',
}
