// Chosen once, as the application starts: it keeps what it finds then, whatever size the page gets later.
const hasTotals = matchMedia('(min-width: 1024px)').matches
if (hasTotals) {
  const totals = document.createElement('aside')
  totals.id = 'totals'
  totals.textContent = 'Totals: 12'
  document.body.append(totals)
}

function showReport(name: string): void {
  const width = innerWidth
  document.querySelector('#state')!.textContent = `${name} at ${width}`
}

for (const button of document.querySelectorAll<HTMLElement>('[data-report]'))
  button.addEventListener('click', () =>
    showReport(button.dataset.report ?? ''),
  )

document.querySelector('#open-menu')!.addEventListener('click', () => {
  document.querySelector('#drawer')!.toggleAttribute('hidden')
})
