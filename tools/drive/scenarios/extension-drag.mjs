import { taskBoard } from './shared/taskBoard.mjs'

/**
 * Three drags of rows that Chrome itself drags: to a place that takes nothing, of a row whose page prevents the drag, and to its new place,
 * with a pause as a drag begins, as one is prevented and as one is dropped. The first two change nothing, and a sentence says why.
 */
export default {
  ...taskBoard,
  name: 'Task board and its dragged rows',
  clicks: [
    {
      title: 'Drag Cook to the finished tasks',
      kind: 'drag',
      selector: '#task-cook',
      to: '#finished',
    },
    {
      title: 'Drag the fixed Sweep before Water',
      kind: 'drag',
      selector: '#task-sweep',
      to: '#task-water',
    },
    {
      title: 'Drag Cook before Water',
      kind: 'drag',
      selector: '#task-cook',
      to: '#task-water',
    },
  ],
  stops: [
    {
      path: 'tasks.js',
      at: 'event.dataTransfer.setData(',
      context: 'page',
      afterClick: 1,
    },
    {
      path: 'tasks.js',
      at: 'keeps its place',
      context: 'page',
      afterClick: 2,
    },
    {
      path: 'tasks.js',
      at: 'const next = taskOf(event.target)',
      context: 'page',
      afterClick: 3,
    },
    {
      path: 'worker.js',
      at: 'await chrome.storage.local.set(',
      context: 'service-worker',
      afterClick: 3,
    },
  ],
  pauses: [
    { stop: 1, after: 1 },
    { stop: 2, after: 2 },
    { stop: 3, after: 3 },
    { stop: 4, after: 3 },
  ],
  notes: [
    'Operation 1 (Drag Cook to the finished tasks)',
    'Operation 2 (Drag the fixed Sweep before Water)',
  ],
  sent: [],
  operations: [
    {
      kind: 'drag',
      title: 'Drag Cook to the finished tasks',
      outcome: 'done',
      stops: [1],
    },
    {
      kind: 'drag',
      title: 'Drag the fixed Sweep before Water',
      outcome: 'done',
      stops: [2],
    },
    {
      kind: 'drag',
      title: 'Drag Cook before Water',
      outcome: 'done',
      stops: [3, 4],
    },
  ],
  after: [
    { name: 'Cook' },
    { name: 'Water' },
    { name: 'Sweep', isFixed: true },
  ],
  application: 'task-board',
}
