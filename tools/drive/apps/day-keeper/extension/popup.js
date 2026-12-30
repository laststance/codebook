const days = document.getElementById('days')
const label = document.getElementById('label')
const state = document.getElementById('state')

/** Nothing is kept for longer than a month: a larger number goes back to the most that the field allows. */
days.addEventListener('input', () => {
  const asked = Number(days.value)
  days.value = Math.min(asked, Number(days.max))
})

label.addEventListener('input', () => {
  label.value = label.value.toUpperCase()
})

document.getElementById('keep').addEventListener('click', async () => {
  const kept = { days: Number(days.value), label: label.value }
  await chrome.storage.local.set({ kept })
  state.textContent = `Kept ${kept.label} for ${kept.days} days`
})
