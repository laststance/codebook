/** What every scenario of the application with two layouts shares: the stop in the handler of both menus, which reads how wide the page is. */
export const reportAfter = (after) => ({
  path: 'src/reports.ts',
  at: "document.querySelector('#state')",
  in: 'browser',
  after,
  see: ['width', 'name'],
})
