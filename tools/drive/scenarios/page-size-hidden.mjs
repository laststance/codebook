import { reportAfter } from './shared/reports.mjs'

// The menu of the wide layout on a phone: it is in the page and nobody sees it. The refusal names the page's size and how to have another.
export default {
  application: 'two-layouts',
  name: 'The menu that a phone does not show',
  adapter: 'vite-dev',
  entryPath: '/',
  extra: { viewport: { width: 390, height: 844 } },
  before: [{ kind: 'visible', selector: '#open-menu' }],
  afterAll: [{ kind: 'text', selector: '#state', equals: 'Charts at 390' }],
  operations: [{ kind: 'click', title: 'Charts', selector: '#charts' }],
  stops: [reportAfter(1)],
  pauses: 0,
  endsWith: "not visible at the run's page size, 390 × 844.",
}
