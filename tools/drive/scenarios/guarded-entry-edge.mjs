import { guardedEntry } from './shared/guarded-visit.mjs'

export default {
  application: 'guarded-edge15',
  ...guardedEntry('middleware.ts'),
}
