import { reportAfter } from './shared/reports.mjs'

// The same application as on a phone: the menu stands behind a button.
export default {
  application: 'two-layouts',
  name: 'Charts on a phone',
  adapter: 'vite-dev',
  entryPath: '/',
  extra: { viewport: { width: 390, height: 844 } },
  before: [{ kind: 'visible', selector: '#open-menu' }],
  afterAll: [{ kind: 'text', selector: '#state', equals: 'Charts at 390' }],
  operations: [
    { kind: 'click', title: 'Menu', selector: '#open-menu' },
    { kind: 'click', title: 'Charts', selector: '#drawer-charts' },
  ],
  stops: [reportAfter(2)],
  sees: [390],
}
