import { reportAfter } from './shared/reports.mjs'

// A learner presses "Charts on the left", which stands there from 768 pixels on. The totals beside it are there only when the first script found 1024 or more.
export default {
  application: 'two-layouts',
  name: 'Charts on the left',
  adapter: 'vite-dev',
  entryPath: '/',
  before: [
    { kind: 'visible', selector: '#side-menu' },
    { kind: 'visible', selector: '#totals' },
  ],
  afterAll: [{ kind: 'text', selector: '#state', equals: 'Charts at 1280' }],
  operations: [{ kind: 'click', title: 'Charts', selector: '#charts' }],
  stops: [reportAfter(1)],
  sees: [1280],
}
