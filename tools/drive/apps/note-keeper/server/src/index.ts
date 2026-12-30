import { createServer } from 'node:http'

import { answer } from './notes'

createServer((request, response) => void answer(request, response)).listen(
  4240,
  '127.0.0.1',
  () => console.log('Listening on 4240'),
)
