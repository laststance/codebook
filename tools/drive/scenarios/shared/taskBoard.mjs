/**
 * The made-up extension that keeps tasks and days in an order: its popup shows the tasks, its page both lists. The task that is fixed
 * prevents its own drag.
 * @example export default { ...taskBoard, name: 'Right click', clicks: [...], stops: [...], pauses: [...] }
 */
export const taskBoard = {
  profile: 'chrome-extension',
  extensionRoot: 'extension',
  surface: { kind: 'popup' },
  observe: { kind: 'storage', key: 'tasks' },
  extra: {
    seed: {
      storage: {
        tasks: [
          { name: 'Water' },
          { name: 'Sweep', isFixed: true },
          { name: 'Cook' },
        ],
      },
    },
  },
}
