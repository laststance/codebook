// A block of its own: each press brings this file into the same page again.
{
  const mark = document.createElement('p')
  mark.id = 'mark'
  mark.textContent = 'This page is marked'
  document.body.prepend(mark)
}
