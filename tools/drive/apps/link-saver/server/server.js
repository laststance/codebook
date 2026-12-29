import { createServer } from 'node:http'

const links = []

/** Reads a request's body as JSON. */
async function bodyOf(request) {
  let text = ''
  for await (const part of request) text += part
  return JSON.parse(text)
}

const server = createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1')
  response.setHeader('access-control-allow-origin', '*')
  response.setHeader('content-type', 'application/json')
  if (request.method === 'GET' && pathname === '/links') {
    const title = searchParams.get('title')
    const isSaved = links.some((link) => link.title === title)
    return response.end(JSON.stringify({ isSaved }))
  }
  if (request.method === 'POST' && pathname === '/links') {
    const link = await bodyOf(request)
    links.push(link)
    return response.end(JSON.stringify({ count: links.length }))
  }
  response.statusCode = 404
  response.end('{}')
})

server.listen(4230, '127.0.0.1', () => console.log('Listening on 4230'))
