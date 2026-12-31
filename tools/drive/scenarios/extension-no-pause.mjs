import { taskBoard } from './shared/taskBoard.mjs'

/** A stop in the branch that this path never takes: nothing pauses, and what was done and what it stored are kept all the same. */
export default {
  ...taskBoard,
  name: 'Task board without a pause',
  clicks: [
    { title: 'Write Rest', kind: 'text', selector: '#name', text: 'Rest' },
    { title: 'Add it', selector: '#add' },
  ],
  stops: [
    {
      path: 'tasks.js',
      at: 'is there already',
      context: 'page',
      afterClick: 2,
    },
  ],
  pauses: [],
  missed: [{ stop: 1, reason: 'not-seen' }],
  sent: [],
  operations: [
    { kind: 'text', title: 'Write Rest', outcome: 'done', stops: [] },
    { kind: 'click', title: 'Add it', outcome: 'done', stops: [] },
  ],
  kept: {
    missing: ['EXTENSION_HISTORY_STOP_NOT_REACHED'],
    events: ['operation', 'operation', 'result'],
  },
  before: [
    { name: 'Water' },
    { name: 'Sweep', isFixed: true },
    { name: 'Cook' },
  ],
  after: [
    { name: 'Water' },
    { name: 'Sweep', isFixed: true },
    { name: 'Cook' },
    { name: 'Rest' },
  ],
  application: 'task-board',
}
