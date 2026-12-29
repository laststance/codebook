import { guardedVisit } from './shared/guarded-visit.mjs'

export default {
  application: 'guarded-proxy16',
  ...guardedVisit('proxy.ts'),
}
