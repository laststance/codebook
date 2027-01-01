import { linkSaver } from './shared/linkSaver.mjs'

/** A popup is as large as its content: a declared size is refused before anything starts, and the refusal says so. */
export default {
  ...linkSaver,
  name: 'Link saver popup at a declared size',
  extra: { ...linkSaver.extra, viewport: { width: 390, height: 844 } },
  stops: [
    { path: 'popup.js', at: 'const openedAt', context: 'page', afterClick: 0 },
  ],
  refused: 'a popup is as large as its own content makes it',
  application: 'link-saver',
}
