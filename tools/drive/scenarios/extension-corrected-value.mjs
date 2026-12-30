/** A form that corrects what somebody types: the number goes back to its limit and the label turns into capitals, and the run goes on to what is kept. */
export default {
  profile: 'chrome-extension',
  name: 'Day keeper corrects its form',
  extensionRoot: 'extension',
  surface: { kind: 'popup' },
  clicks: [
    { title: 'Too many days', kind: 'text', selector: '#days', text: '999' },
    {
      title: 'Keep',
      selector: '#keep',
      inputs: [{ selector: '#label', text: 'bread' }],
    },
  ],
  stops: [
    {
      path: 'popup.js',
      at: 'days.value = Math.min(',
      context: 'page',
      afterClick: 1,
    },
    { path: 'popup.js', at: 'const kept = {', context: 'page', afterClick: 2 },
  ],
  pauses: [
    { stop: 1, after: 1 },
    { stop: 2, after: 2 },
  ],
  notes: [
    'Operation 1 (Too many days) was sent, but its control does not hold what was sent: the app changed it.',
    'Input 1 of operation 2 (Keep) was sent, but its control does not hold what was sent: the app changed it.',
  ],
  observe: { kind: 'text', selector: '#state' },
  after: 'Kept BREAD for 30 days',
  application: 'day-keeper',
}
