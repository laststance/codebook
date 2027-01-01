import { guardedEntry } from './shared/guarded-visit.mjs'

export default { application: 'guarded-proxy16', ...guardedEntry('proxy.ts') }
