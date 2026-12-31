import { taskBoard } from './shared/taskBoard.mjs'

/** A drag that the page makes itself out of the pointer's events: the pressed row holds the pointer, and a preview lies under it all the way. */
export default {
  ...taskBoard,
  name: 'Task board and its days',
  surface: { kind: 'page', path: 'board.html' },
  clicks: [
    {
      title: 'Drag Thursday before Monday',
      kind: 'drag',
      selector: '#day-thursday',
      to: '#day-monday',
    },
  ],
  stops: [
    { path: 'days.js', at: 'row.setPointerCapture(', context: 'page' },
    { path: 'days.js', at: 'const others = names.filter(', context: 'page' },
  ],
  pauses: [
    { stop: 1, after: 1 },
    { stop: 2, after: 1 },
  ],
  notes: [],
  sent: [],
  operations: [
    {
      kind: 'drag',
      title: 'Drag Thursday before Monday',
      outcome: 'done',
      stops: [1, 2],
    },
  ],
  observe: { kind: 'storage', key: 'days' },
  after: ['Thursday', 'Monday', 'Tuesday', 'Wednesday'],
  application: 'task-board',
}
