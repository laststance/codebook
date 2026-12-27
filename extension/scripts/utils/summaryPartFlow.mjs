/**
 * Serves the pages a webview of the editor is made of, so the Application pane's page with the Learning summary runs in Chrome as it does in Cursor.
 *
 * Why: the editor writes an extension's page into a frame of a page of its own, on another site than the editor's window; the keyboard, the colors and the page's policy all pass through that frame. `/window` stands for the editor's window with a text field beside the pane, `/host` for the editor's page (VS Code 1.151 `webview/browser/pre/index.html`: the same sandbox, `fake.html`, `document.write`, the default styles in front of the extension's policy, and the key listeners on the written page's window).
 * `understanding-focus-qa.mjs` calls it for each request of its server.
 *
 * @param url - The request's address.
 * @param port - The server's port.
 * @returns The page, or `undefined` for an address that is not one of these.
 * @example summaryPartPage('/window', 4100)
 */
export function summaryPartPage(url, port) {
  const { pathname } = new URL(url, 'http://localhost')
  // The window and the pane are two sites, as in the editor, so the browser keeps their keyboards apart.
  if (pathname === '/window')
    return `<!doctype html><title>Codebook summary part</title><style>body{margin:0}iframe{position:absolute;left:0;top:40px;width:446px;height:var(--height,880px);border:0}</style><input id="elsewhere" aria-label="elsewhere"><iframe allow="clipboard-read; clipboard-write" src="http://localhost:${port}/host"></iframe>`
  if (pathname === '/fake') return '<!doctype html><html><body></body></html>'
  if (pathname !== '/host') return undefined
  return `<!doctype html><style>body{margin:0}</style><script>
const styles = 'body{background-color:transparent;color:var(--vscode-editor-foreground);margin:0;padding:0 20px}img{max-width:100%;max-height:100%}';
window.sent = []; window.keys = [];
window.writePage = (html) => new Promise((resolve) => {
  // The editor gives the new page the keyboard when the old one had it.
  const hadKeyboard = document.hasFocus();
  document.getElementById('pane')?.remove();
  const frame = Object.assign(document.createElement('iframe'), { id: 'pane', src: '/fake' });
  frame.setAttribute('sandbox', 'allow-same-origin allow-pointer-lock allow-scripts allow-downloads');
  frame.setAttribute('allow', 'cross-origin-isolated; autoplay; clipboard-read; clipboard-write;');
  frame.style.cssText = 'position:absolute;width:100%;height:100%;border:0';
  document.body.append(frame);
  frame.contentWindow.addEventListener('DOMContentLoaded', () => setTimeout(() => {
    const page = new DOMParser().parseFromString(html, 'text/html'), script = page.createElement('script'), style = page.createElement('style');
    script.textContent = "globalThis.acquireVsCodeApi = (() => { let isTaken = false, state; const host = window.parent; return () => { if (isTaken) throw new Error('An instance of the VS Code API has already been acquired'); isTaken = true; return { postMessage: (message) => host.sent.push(message), getState: () => state, setState: (next) => { state = next } } } })(); delete window.parent; delete window.top; delete window.frameElement;";
    style.id = '_defaultStyles'; style.textContent = styles;
    page.head.prepend(style, script);
    page.documentElement.style.cssText = '--vscode-foreground:rgb(10, 20, 30);--vscode-editor-background:rgb(250, 250, 250)';
    page.body.classList.add('vscode-light');
    const { contentDocument } = frame;
    contentDocument.open(); contentDocument.write('<!DOCTYPE html>' + page.documentElement.outerHTML); contentDocument.close();
    // The editor keeps the browser from carrying out what it carries out itself: copy, cut, paste, undo and redo.
    for (const type of ['keydown', 'keyup']) frame.contentWindow.addEventListener(type, (event) => {
      if ((event.metaKey || event.ctrlKey) && [67, 86, 88, 89, 90].includes(event.keyCode)) event.preventDefault();
      window.keys.push({ type, key: event.key, code: event.code, keyCode: event.keyCode, altKey: event.altKey, ctrlKey: event.ctrlKey });
    });
    frame.contentWindow.addEventListener('load', () => { if (hadKeyboard) frame.contentWindow.focus(); resolve() });
  }, 0));
});
window.ask = (content) => {
  const { page } = window.sent.findLast((message) => message.type === 'codebook-summary');
  document.getElementById('pane').contentWindow.postMessage({ type: 'codebook-summary', page, content }, '*');
};
window.post = (message) => document.getElementById('pane').contentWindow.postMessage(message, '*');
// The editor gives a pane the keyboard at the page it wrote.
window.giveKeyboard = () => document.getElementById('pane').contentWindow.focus();
</script>`
}

/**
 * Drives the Application pane's page with the Learning summary below the application as a learner does, and adds its cases to `collected`.
 * Runs in the browser CLI ({@link readerDomFlowText}), so it uses only its parameters and what it defines.
 * @param page - The browser page.
 * @param options - The pages, the summary's message and the server's address.
 * @param collected - The lists of cases and page errors.
 */
export async function summaryPartFlow(page, options, collected) {
  const { cases, errors } = collected
  page.on('pageerror', (error) => errors.push(String(error)))
  page.setDefaultTimeout(5_000)
  /** Adds a case with what was read. */
  const add = (name, actual, passed) => cases.push({ name, actual, passed })
  await page.setViewportSize({ width: 900, height: 960 })
  // The editor lets a webview read the clipboard.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(`${options.url}window`)
  const frameNamed = (test) => page.frames().find((frame) => test(frame.url()))
  await page.waitForFunction(() => frames.length === 1)
  const host = frameNamed((url) => url.endsWith('/host'))
  await host.waitForFunction(() => typeof window.writePage === 'function')
  /** The Application pane's page, and the summary's frame in it. */
  const pane = () => frameNamed((url) => url.endsWith('/fake'))
  const summary = () => frameNamed((url) => url === 'about:srcdoc')
  /** Loads a page into the pane and gives it the summary, as the extension does. */
  const open = async (html, height, extra = {}) => {
    await page.evaluate(
      (height) =>
        window.document.body.style.setProperty('--height', `${height}px`),
      height,
    )
    await host.evaluate((html) => {
      window.sent = []
      return window.writePage(html)
    }, html)
    await host.waitForFunction(() =>
      window.sent.some((message) => message.content?.kind === 'page-ready'),
    )
    const before = await parts()
    await host.evaluate((content) => window.ask(content), {
      kind: 'document',
      html: options.summary,
      share: 0.5,
      isHidden: false,
      hadKeyboard: false,
      ...extra,
    })
    await host.waitForFunction(() =>
      window.sent.some((message) => message.content?.message?.type === 'ready'),
    )
    await host.evaluate(
      (message) => window.ask({ kind: 'message', message }),
      options.message,
    )
    await summary().waitForFunction(() =>
      document.getElementById('learning-step-understood')?.checkVisibility(),
    )
    return before
  }
  /** Reads how high the two parts stand, and whether the page scrolls. */
  const parts = () =>
    pane().evaluate(() => {
      const heightOf = (id) =>
        Math.round(
          document.getElementById(id)?.getBoundingClientRect().height ?? 0,
        )
      return {
        pane: innerHeight,
        application: heightOf('application-part'),
        summary: heightOf('summary-part'),
        hasScroll: document.documentElement.scrollHeight > innerHeight,
      }
    })
  /** The last thing of a kind the pane told the extension. */
  const lastReport = (kind) =>
    host.evaluate(
      (kind) =>
        window.sent.findLast((message) => message.content?.kind === kind)
          ?.content,
      kind,
    )
  /** Says where the keyboard stands: the control in the summary, or the part of the pane. */
  const keyboard = async () => ({
    inSummary: await summary().evaluate(() =>
      document.hasFocus() ? document.activeElement.id || 'body' : false,
    ),
    inPane: await pane().evaluate(
      () => document.hasFocus() && (document.activeElement.id || 'body'),
    ),
  })

  for (const [name, html] of Object.entries(options.pages))
    for (const height of [880, 560]) {
      const before = await open(html, height)
      const after = await parts()
      add(
        `${name}, ${height} px high: the summary gets the lower half below the application, and the page itself does not scroll`,
        { before, after },
        before.summary === 0 &&
          Math.abs(after.summary - height / 2) <= 1 &&
          Math.abs(after.application + after.summary - height) <= 1 &&
          !after.hasScroll,
      )
    }

  /** Reads whether the output of a server's replay can be read above the summary. */
  const serverOutput = () =>
    pane().evaluate(() => {
      const part = document.getElementById('application-part')
      const output = document.getElementById('test-output')
      output.scrollIntoView({ block: 'nearest' })
      const { top, bottom, height } = output.getBoundingClientRect()
      const line = parseFloat(getComputedStyle(output).lineHeight)
      const partBottom = part.getBoundingClientRect().bottom
      return {
        lines: Math.floor((height - 18) / line),
        inPart: top >= -1 && bottom <= partBottom + 1,
        response: Math.round(
          document
            .getElementById('test-output-response-body')
            .getBoundingClientRect().height,
        ),
        part: Math.round(partBottom),
      }
    })
  for (const height of [880, 640, 560]) {
    await open(options.serverPage, height)
    const server = await serverOutput()
    add(
      `a server's replay, ${height} px high: six lines of the recorded output can be read above the summary, and the response takes a third of that part at most`,
      server,
      server.lines >= 6 &&
        server.inPart &&
        server.response <= server.part * 0.31,
    )
  }

  for (const height of [880, 640, 560]) {
    await open(options.extensionPage, height)
    const picture = await pane().evaluate(() => {
      const image = document.getElementById('test-output-frame-image')
      const box = image.getBoundingClientRect()
      return {
        width: Math.round(box.width),
        height: Math.round(box.height),
        ratio: Number((box.width / box.height).toFixed(1)),
        bottom: Math.round(box.bottom),
        part: Math.round(
          document.getElementById('application-part').getBoundingClientRect()
            .bottom,
        ),
      }
    })
    add(
      `a Chrome extension's replay, ${height} px high: the whole recorded picture fits above the summary`,
      picture,
      picture.height >= 80 && picture.bottom <= picture.part,
    )
  }

  await open(options.pages['a recorded page'], 880)
  const reached = await summary().evaluate(() => {
    const step = document.getElementById('learning-step-understood')
    step.scrollIntoView({ block: 'center' })
    const { top, bottom } = step.getBoundingClientRect()
    return { top, bottom, height: innerHeight, scrolled: scrollY }
  })
  const paneScroll = await pane().evaluate(() => scrollY)
  add(
    'scrolling the summary alone brings I understand this step into view',
    { reached, paneScroll },
    reached.top >= 0 && reached.bottom <= reached.height && paneScroll === 0,
  )

  await summary().focus('#learning-step-understood')
  await host.evaluate(() => (window.keys = []))
  await page.keyboard.press('Control+Alt+9')
  const presses = await host.evaluate(() =>
    window.keys.filter((key) => key.code === 'Digit9'),
  )
  add(
    'a shortcut of the editor pressed in the summary reaches the editor once, down and up',
    presses,
    presses.length === 2 &&
      presses.every((key) => key.keyCode === 57 && key.ctrlKey && key.altKey),
  )

  await summary().focus('#title')
  await page.keyboard.press('Shift+Slash')
  const lists = {
    summary: await summary().evaluate(
      () => document.querySelectorAll('dialog[open]').length,
    ),
    pane: await pane().evaluate(
      () => document.querySelectorAll('dialog[open]').length,
    ),
    asked: await host.evaluate(
      () =>
        window.sent.filter((message) => message.type === 'keyboard-shortcuts')
          .length,
    ),
  }
  add(
    '? pressed in the summary opens the summary’s list and no second one',
    lists,
    lists.summary === 1 && lists.pane === 0 && lists.asked === 0,
  )
  // The list gives the focus back in its own `close` event, which comes later than the key.
  await summary().evaluate(() => {
    document.querySelector('dialog[open]').addEventListener('close', () => {
      window.isListClosed = true
    })
  })
  await page.keyboard.press('Escape')
  await summary().waitForFunction(() => window.isListClosed)

  const copied = await summary().evaluate(() => {
    window.copied = undefined
    document.addEventListener('copy', () => {
      window.copied = getSelection().toString()
    })
    const title = document.getElementById('title')
    getSelection().selectAllChildren(title)
    return title.textContent
  })
  await host.evaluate(() => (window.keys = []))
  await page.keyboard.press('ControlOrMeta+C')
  const copy = {
    text: await summary().evaluate(() => window.copied),
    keysOfTheEditor: await host.evaluate(
      () => window.keys.filter((key) => key.code === 'KeyC').length,
    ),
  }
  add(
    'copy takes the text selected in the summary, and the editor is not asked to copy from the page around it',
    copy,
    copy.text === copied && copy.keysOfTheEditor === 0,
  )

  const isMac = await summary().evaluate(() =>
    navigator.userAgent.includes('Mac'),
  )
  /** What the search field of the summary's own list holds, and where its caret stands. */
  const field = () =>
    summary().evaluate(() => {
      const input = document.querySelector('dialog[open] input')
      return [input.value, input.selectionStart, input.selectionEnd]
    })
  await summary().focus('#title')
  await page.keyboard.press('Shift+Slash')
  await host.evaluate(() => (window.keys = []))
  // In the editor on a Mac the browser pastes nothing into a frame: the Edit menu has taken the key for the page around it.
  await summary().evaluate(() =>
    window.addEventListener('paste', (event) => event.preventDefault(), true),
  )
  await page.keyboard.press('ControlOrMeta+V')
  await summary()
    .waitForFunction(
      () => document.querySelector('dialog[open] input').value !== '',
      undefined,
      { timeout: 2_000 },
    )
    .catch(() => undefined)
  const pasted = await field()
  await page.keyboard.press('ControlOrMeta+Z')
  const undone = await field()
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  const redone = await field()
  await page.keyboard.press('Control+A')
  const afterControlA = await field()
  await page.keyboard.press('ControlOrMeta+Y')
  const isYOfTheEditor = await host.evaluate(() =>
    window.keys.some((key) => key.code === 'KeyY'),
  )
  const editKeys = await host.evaluate(
    () =>
      window.keys.filter((key) => ['KeyV', 'KeyZ'].includes(key.code)).length,
  )
  const length = copied.length
  add(
    'paste, undo and redo work in the search field of the summary’s own list, and Ctrl+A goes to the start of the line on a Mac and selects all elsewhere',
    {
      pasted,
      undone,
      redone,
      afterControlA,
      editKeys,
      isYOfTheEditor,
      isMac,
    },
    pasted[0] === copied &&
      undone[0] === '' &&
      redone[0] === copied &&
      afterControlA.join() === [copied, 0, isMac ? 0 : length].join() &&
      editKeys === 0 &&
      isYOfTheEditor === isMac,
  )
  await summary().evaluate(() => {
    window.isListClosed = false
    document.querySelector('dialog[open]').addEventListener('close', () => {
      window.isListClosed = true
    })
    document.querySelector('dialog[open]').close()
  })
  await summary().waitForFunction(() => window.isListClosed)

  const colors = () =>
    summary().evaluate(() => ({
      text: getComputedStyle(document.documentElement).color,
      theme: [...document.body.classList].filter((name) =>
        name.startsWith('vscode-'),
      ),
      own: document.documentElement.style.getPropertyValue('--of-the-page'),
      editorStyles: getComputedStyle(document.body).backgroundColor,
    }))
  await summary().evaluate(() =>
    document.documentElement.style.setProperty('--of-the-page', 'kept'),
  )
  const light = await colors()
  await pane().evaluate(() => {
    document.documentElement.style.setProperty(
      '--vscode-foreground',
      'rgb(200, 210, 220)',
    )
    document.body.classList.replace('vscode-light', 'vscode-dark')
  })
  await summary().waitForFunction(() =>
    document.body.classList.contains('vscode-dark'),
  )
  const dark = await colors()
  add(
    'the summary has the editor’s colors and follows a change of the theme',
    { light, dark },
    light.text === 'rgb(10, 20, 30)' &&
      light.theme.join() === 'vscode-light' &&
      dark.text === 'rgb(200, 210, 220)' &&
      dark.theme.join() === 'vscode-dark' &&
      dark.own === 'kept' &&
      dark.editorStyles === 'rgba(0, 0, 0, 0)',
  )

  /** Leaves the summary as the learner does in the editor, whose webview takes the focus off the control and tells the page of it; this browser takes the keyboard away without a word. */
  const leaveSummary = async () => {
    await summary().evaluate(() => {
      document.activeElement.blur()
      window.dispatchEvent(new FocusEvent('blur'))
    })
    await page.click('#elsewhere')
  }
  // The editor gives the keyboard back to the page around the frame, as after Escape in its palette.
  await summary().focus('#learning-step-understood')
  await leaveSummary()
  const away = await keyboard()
  await host.evaluate(() => window.giveKeyboard())
  await summary().waitForFunction(() => document.hasFocus())
  const back = await keyboard()
  add(
    'the keyboard comes back to the control in the summary where the learner left the pane',
    { away, back },
    away.inSummary === false && back.inSummary === 'learning-step-understood',
  )

  // A request for the keyboard can come after the learner went on: to the chat, for which the field beside the pane stands. They were in the application's part last, so only the request brings the summary the keyboard.
  await pane().focus('#summary-toggle')
  await pane().evaluate(() => document.activeElement.blur())
  await page.click('#elsewhere')
  await page.keyboard.type('ab')
  await host.evaluate(() => window.ask({ kind: 'keyboard' }))
  await page.keyboard.type('cd')
  const typed = await page.evaluate(
    () => document.getElementById('elsewhere').value,
  )
  await host.evaluate(() => window.giveKeyboard())
  await summary().waitForFunction(() => document.hasFocus())
  const late = { typed, back: await keyboard() }
  add(
    'a late request for the keyboard takes no letter from the chat, and the summary has the keyboard once the learner comes back to the pane',
    late,
    late.typed === 'abcd' && late.back.inSummary !== false,
  )

  // Codebook asks the pane whether it has the keyboard: prepare, reveal the pane, commit.
  await leaveSummary()
  await host.evaluate(() => {
    window.sent = window.sent.filter(
      (message) => message.type === 'codebook-summary',
    )
    window.post({
      type: 'codebook-focus',
      phase: 'prepare',
      requestId: 'request-1',
      expiresAt: Date.now() + 5_000,
    })
  })
  const receipts = () =>
    host.evaluate(() =>
      window.sent.filter(
        (message) => message.type === 'codebook-focus-receipt',
      ),
    )
  await host.waitForFunction(() =>
    window.sent.some((message) => message.phase === 'prepared'),
  )
  await host.evaluate(() => window.giveKeyboard())
  await summary().waitForFunction(() => document.hasFocus())
  await host.evaluate(() => {
    const { epoch } = window.sent.find(
      (message) => message.phase === 'prepared',
    )
    window.post({
      type: 'codebook-focus',
      phase: 'commit',
      requestId: 'request-1',
      epoch,
    })
  })
  // A receipt that never comes is the failure this case looks for.
  await host
    .waitForFunction(
      () => window.sent.some((message) => message.phase === 'focused'),
      undefined,
      { timeout: 1_000 },
    )
    .catch(() => undefined)
  const proof = (await receipts()).map(({ phase, focused }) => [phase, focused])
  add(
    'the Application pane proves that it has the keyboard also when the summary in it takes it',
    proof,
    proof.at(-1)?.join() === 'focused,true',
  )

  // Codebook: Focus Application, with the keyboard in the summary and after the learner left the pane from there.
  await host.evaluate(() => window.ask({ kind: 'application' }))
  await summary().waitForFunction(() => !document.hasFocus())
  const fromSummary = await keyboard()
  await summary().focus('#learning-step-understood')
  await leaveSummary()
  // The editor gives a revealed pane the keyboard a moment later than it delivers a message to it.
  const settlePane = () =>
    pane().evaluate(
      () => new Promise((done) => setTimeout(() => setTimeout(done))),
    )
  await host.evaluate(() => window.ask({ kind: 'application' }))
  await settlePane()
  await host.evaluate(() => window.giveKeyboard())
  await pane().waitForFunction(() => document.hasFocus())
  await settlePane()
  const fromElsewhere = await keyboard()
  await pane().focus('#summary-divider')
  await host.evaluate(() => window.ask({ kind: 'application' }))
  await settlePane()
  const fromDivider = await keyboard()
  add(
    'Focus Application gives the application the keyboard, also when the summary had it last or its divider has it',
    { fromSummary, fromElsewhere, fromDivider },
    fromDivider.inPane === 'application-part' &&
      fromSummary.inSummary === false &&
      fromSummary.inPane === 'application-part' &&
      fromElsewhere.inSummary === false &&
      fromElsewhere.inPane !== false,
  )

  await summary().focus('#title')
  await pane().focus('#summary-toggle')
  const moved = await keyboard()
  await page.click('#elsewhere')
  await host.evaluate(() => window.giveKeyboard())
  const stayed = await keyboard()
  add(
    'the keyboard goes from the summary to the pane’s own controls, and after leaving the pane it does not jump into the summary',
    { moved, stayed },
    moved.inPane === 'summary-toggle' &&
      moved.inSummary === false &&
      stayed.inSummary === false,
  )

  const box = await (await pane().$('#summary-divider')).boundingBox()
  await page.mouse.move(box.x + 100, box.y + 3)
  await page.mouse.down()
  await page.mouse.move(box.x + 100, box.y - 197, { steps: 4 })
  await page.mouse.up()
  const dragged = { parts: await parts(), report: await lastReport('share') }
  await pane().focus('#summary-divider')
  await page.keyboard.press('ArrowDown')
  const stepped = { parts: await parts(), report: await lastReport('share') }
  for (let press = 0; press < 20; press++) await page.keyboard.press('ArrowUp')
  const highest = await parts()
  add(
    'the learner moves the divider with the pointer and with the arrow keys, and the application keeps a fifth of the pane',
    { dragged, stepped, highest },
    Math.abs(dragged.parts.summary - 640) <= 3 &&
      Math.abs(dragged.report.share - 640 / 880) < 0.01 &&
      dragged.parts.summary - stepped.parts.summary === 44 &&
      highest.application === 176,
  )

  await pane().click('#summary-toggle')
  const hidden = { parts: await parts(), report: await lastReport('hidden') }
  await pane().click('#summary-toggle')
  const shown = { parts: await parts(), report: await lastReport('hidden') }
  add(
    'Hide leaves the summary’s bar with Show, and Show brings the summary back at its height',
    { hidden, shown },
    hidden.parts.summary <= 40 &&
      hidden.report.isHidden === true &&
      shown.parts.summary === highest.summary &&
      shown.report.isHidden === false,
  )

  await summary().focus('#learning-step-understood')
  await host.evaluate(() => window.giveKeyboard())
  await open(options.pages['a recorded output'], 880, { hadKeyboard: true })
  const next = await keyboard()
  add(
    'a page written for another replay goes on with the keyboard in the summary, when it stood there',
    next,
    next.inSummary !== false,
  )
  await page.click('#elsewhere')
  await open(options.pages['a recorded output'], 880, { hadKeyboard: true })
  const elsewhere = await page.evaluate(() => document.activeElement.id)
  add(
    'a page written while the keyboard stands elsewhere takes it from nobody',
    elsewhere,
    elsewhere === 'elsewhere',
  )
  await host.evaluate(() => window.ask({ kind: 'withdraw' }))
  await pane().waitForFunction(
    () => !document.body.classList.contains('has-summary'),
  )
  const withdrawn = await parts()
  add(
    'without the summary the page is the application’s alone',
    withdrawn,
    withdrawn.summary === 0,
  )

  // protects=the replay's controls take half of the Learning summary below the application, and the explanation has a few lines; fails_when=the controls take more height than their three low rows and one line of marks, or one of them cannot be pressed; no_claim=the fonts of an editor and the width of its pane.
  await open(options.pages['a recorded page'], 816)
  for (const { name, mostPx, message } of options.transports) {
    await host.evaluate(
      (message) => window.ask({ kind: 'message', message }),
      message,
    )
    // The marks and the note stand once the message is drawn.
    await summary().waitForFunction(
      ([hasMarks, hasNote]) => {
        const isDrawn = (selector) =>
          Boolean(document.querySelector(selector)?.checkVisibility())
        return (
          isDrawn('#recording-status:not(:empty)') &&
          isDrawn('.operation-mark') === hasMarks &&
          isDrawn('#first-execution-note') === hasNote
        )
      },
      [
        Boolean(message.recording.operations),
        Boolean(message.recording.firstExecutionNote),
      ],
    )
    const low = await summary().evaluate(() => {
      const transport = document.getElementById('recording-transport'),
        { top, bottom } = transport.getBoundingClientRect(),
        controls = [
          ...transport.querySelectorAll('button,input,summary'),
        ].filter((control) => control.checkVisibility())
      return {
        page: { width: innerWidth, height: innerHeight },
        transportPx: Math.round((bottom - top) * 10) / 10,
        leftForExplanationPx: Math.floor(top),
        controls: controls.map(
          (control) =>
            control.getAttribute('aria-label') || control.textContent.trim(),
        ),
        outOfReach: controls
          .filter((control) => {
            const box = control.getBoundingClientRect()
            return (
              Math.min(box.width, box.height) < 24 ||
              !control.contains(
                document.elementFromPoint(
                  (box.left + box.right) / 2,
                  (box.top + box.bottom) / 2,
                ),
              )
            )
          })
          .map((control) => control.id || control.textContent),
        words: transport.innerText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        markLines: new Set(
          [...transport.querySelectorAll('.operation-mark')].map(
            (mark) => mark.getBoundingClientRect().top,
          ),
        ).size,
        hasScroll:
          transport.scrollHeight > transport.clientHeight ||
          document.documentElement.scrollWidth > innerWidth,
      }
    })
    await page.screenshot({
      path: `${options.output}/summary-controls-${name.replace(/\W+/g, '-')}.png`,
    })
    add(
      `below the application, in a summary of 446 × 372 px, the controls of a page’s replay ${name} take at most ${mostPx} px, and each can be pressed`,
      low,
      low.page.width === 446 &&
        Math.abs(low.page.height - 372) <= 6 &&
        low.transportPx <= mostPx &&
        low.outOfReach.length === 0 &&
        low.markLines === (name.startsWith('with nine') ? 1 : 0) &&
        !low.hasScroll,
    )
  }

  // protects=a second press of Next stop after a refused one lands on the slider, because the controls moved under the pointer; fails_when=the sentence of a refused move stands between the controls or below them; no_claim=the host's words.
  const places = []
  for (const message of options.refusedMove) {
    await host.evaluate(
      (message) => window.ask({ kind: 'message', message }),
      message,
    )
    await summary().waitForFunction(
      (isRefused) =>
        document.querySelector('#next-event')?.checkVisibility() &&
        document
          .getElementById('recording-status')
          .classList.contains('visually-hidden') !== isRefused,
      Boolean(message.nodeHistoryRefusal),
    )
    places.push(
      await summary().evaluate(() => {
        const topOf = (id) =>
          Math.round(document.getElementById(id).getBoundingClientRect().top)
        return {
          controls: ['playback-toggle', 'playhead', 'recorded-moment'].map(
            topOf,
          ),
          sentence: topOf('recording-status'),
        }
      }),
    )
  }
  const [offered, refused] = places
  add(
    'in the Learning summary a refused move is told above the controls, and none of them moves under the pointer',
    { offered, refused },
    refused.controls.join() === offered.controls.join() &&
      refused.sentence < refused.controls[0],
  )
}
