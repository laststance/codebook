import streamed from './held-server.mjs'

// On webpack each module stands twice in the page's script, as text and in its map: about 45 MB for this page.
export default {
  ...streamed,
  application: 'streamed-list-large',
  name: 'A page with a very large built script',
}
