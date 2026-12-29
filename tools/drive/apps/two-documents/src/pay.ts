const PRICES = [300, 450]

const total = PRICES.reduce((sum, price) => sum + price, 0)

document.querySelector('#confirm')?.addEventListener('click', () => {
  const paid = `Paid ${total}`
  const state = document.querySelector('#state')
  if (state) state.textContent = paid
})
