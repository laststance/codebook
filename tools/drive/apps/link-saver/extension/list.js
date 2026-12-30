const list = document.querySelector('#list')
const menu = document.querySelector('#menu')
const state = document.querySelector('#state')
const loadedAt = Date.now()
let chosen = ''

/** Draws the stored order. */
async function draw() {
  const { order = [] } = await chrome.storage.local.get('order')
  list.replaceChildren(
    ...order.map((name) => {
      const row = document.createElement('li')
      row.id = name.toLowerCase()
      row.textContent = name
      row.draggable = true
      return row
    }),
  )
  document.body.dataset.loadedAt = String(loadedAt)
}

list.addEventListener('dragstart', (event) => {
  const name = event.target.textContent
  event.dataTransfer.setData('text/plain', name)
})
list.addEventListener('dragover', (event) => event.preventDefault())
list.addEventListener('drop', async (event) => {
  event.preventDefault()
  const moved = event.dataTransfer.getData('text/plain')
  const before = event.target.textContent
  if (moved === before) return
  const { order } = await chrome.storage.local.get('order')
  const rest = order.filter((name) => name !== moved)
  rest.splice(rest.indexOf(before), 0, moved)
  await chrome.storage.local.set({ order: rest })
  await draw()
  state.textContent = `Moved ${moved} before ${before}`
})

list.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  chosen = event.target.textContent
  menu.style.left = `${event.clientX}px`
  menu.style.top = `${event.clientY}px`
  menu.hidden = false
})
document.querySelector('#remove').addEventListener('click', async () => {
  const { order } = await chrome.storage.local.get('order')
  await chrome.storage.local.set({
    order: order.filter((name) => name !== chosen),
  })
  menu.hidden = true
  await draw()
  state.textContent = `Removed ${chosen}`
})

void draw()
