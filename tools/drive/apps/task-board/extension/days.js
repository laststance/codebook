/** A press becomes a drag once the pointer has moved this far. */
const DRAG_STARTS_PX = 5
const days = document.querySelector('#days')
const preview = document.querySelector('#preview')
let names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday']
let held

/** Draws the days in their order. */
function drawDays() {
  days.replaceChildren(
    ...names.map((name) => {
      const row = document.createElement('li')
      row.id = `day-${name.toLowerCase()}`
      row.textContent = name
      return row
    }),
  )
}

days.addEventListener('pointerdown', (event) => {
  const row = event.target.closest('li')
  if (!row || event.button !== 0) return
  // From here on the row gets every event of this pointer, wherever it goes.
  row.setPointerCapture(event.pointerId)
  held = { name: row.textContent, x: event.clientX, y: event.clientY }
})

days.addEventListener('pointermove', (event) => {
  if (!held) return
  const way = Math.hypot(event.clientX - held.x, event.clientY - held.y)
  if (preview.hidden && way < DRAG_STARTS_PX) return
  preview.textContent = held.name
  preview.style.left = `${event.clientX - 10}px`
  preview.style.top = `${event.clientY - 10}px`
  preview.hidden = false
})

days.addEventListener('pointerup', async (event) => {
  const moved = held?.name
  held = undefined
  // A press that never became a drag moves nothing.
  if (!moved || preview.hidden) return
  // The preview lies under the pointer and would be found in place of the row.
  preview.hidden = true
  const below = document.elementFromPoint(event.clientX, event.clientY)
  const next = below?.closest('#days li')?.textContent
  if (!next || next === moved) return
  const others = names.filter((name) => name !== moved)
  others.splice(others.indexOf(next), 0, moved)
  await chrome.storage.local.set({ days: others })
  names = others
  drawDays()
  state.textContent = `${moved} stands before ${next}`
})

void chrome.storage.local.get('days').then((stored) => {
  names = stored.days ?? names
  drawDays()
})
