const list = document.querySelector('#tasks')
const menu = document.querySelector('#menu')
const state = document.querySelector('#state')
let tasks = [{ name: 'Water' }, { name: 'Sweep' }, { name: 'Cook' }]
let chosen = ''

/** Finds the task whose row holds the element. */
const taskOf = (element) =>
  tasks.find(({ name }) => name === element.closest('li')?.textContent)

/** Draws the tasks in their order. */
function drawTasks() {
  list.replaceChildren(
    ...tasks.map(({ name, isFixed = false }) => {
      const row = document.createElement('li')
      row.id = `task-${name.toLowerCase()}`
      row.className = isFixed ? 'fixed' : ''
      row.textContent = name
      row.draggable = true
      return row
    }),
  )
}

/** Has the service worker store the tasks, then shows them. */
async function keepTasks(changed, sentence) {
  const answer = await chrome.runtime.sendMessage({
    kind: 'keep',
    tasks: changed,
  })
  tasks = answer.tasks
  drawTasks()
  state.textContent = sentence
}

list.addEventListener('dragstart', (event) => {
  const task = taskOf(event.target)
  if (task.isFixed) {
    event.preventDefault()
    state.textContent = `${task.name} keeps its place`
    return
  }
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/json', JSON.stringify(task))
})

// Only the list takes a task: nothing answers a drag over the finished tasks.
list.addEventListener('dragover', (event) => {
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
})

list.addEventListener('drop', async (event) => {
  event.preventDefault()
  const moved = JSON.parse(event.dataTransfer.getData('application/json'))
  const next = taskOf(event.target)
  if (!next || next.name === moved.name) return
  const others = tasks.filter(({ name }) => name !== moved.name)
  others.splice(others.indexOf(next), 0, moved)
  await keepTasks(others, `${moved.name} stands before ${next.name}`)
})

list.addEventListener('dragend', (event) => {
  if (event.dataTransfer.dropEffect === 'none')
    state.textContent = `${taskOf(event.target).name} went back`
})

list.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  chosen = taskOf(event.target).name
  menu.style.left = `${event.clientX}px`
  menu.style.top = `${event.clientY}px`
  menu.hidden = false
})

document.querySelector('#remove').addEventListener('click', async () => {
  menu.hidden = true
  const others = tasks.filter(({ name }) => name !== chosen)
  await keepTasks(others, `Removed ${chosen}`)
})

document.querySelector('#add').addEventListener('click', async () => {
  const name = document.querySelector('#name').value.trim()
  if (tasks.some((task) => task.name === name)) {
    state.textContent = `${name} is there already`
    return
  }
  await keepTasks([...tasks, { name }], `Added ${name}`)
})

void chrome.storage.local.get('tasks').then((stored) => {
  tasks = stored.tasks ?? tasks
  drawTasks()
})
