import { guardedVisit } from './shared/guarded-visit.mjs'

export default {
  application: 'guarded-edge14',
  ...guardedVisit('middleware.ts'),
}
