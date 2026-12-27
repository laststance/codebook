/** What {@link readPageContrast} finds in a page as it is painted now. */
export type PageContrast = {
  /** How many texts were measured, so that a page that shows nothing cannot pass. */
  textCount: number
  /** The texts below 4.5:1, each with its ratio. */
  faintTexts: string[]
  /** The controls whose focus ring is missing or below 3:1 against what is around it, each with its ratio. */
  faintRings: string[]
  /** The marks of the operations and the numbers of the present steps whose shape is lost: neither their edge nor their ground is at 3:1 against what is around it, each with its ratio. */
  faintShapes: string[]
  /** The parts marked as the present moment or the pressed choice by color alone. */
  colorOnlyMarks: string[]
  /** How many animations run. */
  moving: number
}

/**
 * Measures a page of Codebook as Chrome paints it: every shown text against the grounds laid over each other under it, every control's focus ring, every mark of the present moment, and what moves.
 * Why in the page: only there are the theme's colors, `color-mix`, opacity and the cascade resolved. A text of a control that cannot be used is left out, as WCAG 1.4.3 does.
 * Written into the page as its source text by shortcutTooltip.test.ts and `scripts/study-bootstrap-qa.mjs`, so it uses only the page's globals.
 * @returns What a learner could not read or tell apart.
 * @example await page.read(`(${readPageContrast.toString()})()`) // => { textCount: 41, faintTexts: [], faintRings: [], faintShapes: [], colorOnlyMarks: [], moving: 0 }
 */
export function readPageContrast(): PageContrast {
  type Color = [red: number, green: number, blue: number, alpha: number]
  /** Reads a computed color: `rgb(…)`, `rgba(…)` or `color(srgb …)`, whose channels go from 0 to 1. */
  const colorOf = (computed: string): Color => {
    const [red = 0, green = 0, blue = 0, alpha = 1] = (
      computed.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []
    ).map(Number)
    const scale = computed.startsWith('color(') ? 255 : 1
    return [red * scale, green * scale, blue * scale, alpha]
  }
  /** Lays a color over another one; what neither covers stays open for what is under both. */
  const over = (top: Color, ground: Color): Color => {
    const groundShare = ground[3] * (1 - top[3]),
      alpha = top[3] + groundShare
    const channel = (index: 0 | 1 | 2): number =>
      alpha === 0
        ? 0
        : (top[index] * top[3] + ground[index] * groundShare) / alpha
    return [channel(0), channel(1), channel(2), alpha]
  }
  /** Fades a color as an element's `opacity` does. */
  const faded = (
    [red, green, blue, alpha]: Color,
    { opacity }: CSSStyleDeclaration,
  ): Color => [red, green, blue, alpha * Number(opacity)]
  /**
   * Gives the color seen where something is painted on an element. As the browser does, each element lays what stands on it over its own ground and fades both together by its opacity, before they lie on the element around it: a ground inside a faded parent is faded too.
   */
  const seenOn = (element: Element | null, painted: Color): Color => {
    if (!element) return over(painted, [255, 255, 255, 1])
    const style = getComputedStyle(element)
    return seenOn(
      element.parentElement,
      faded(over(painted, colorOf(style.backgroundColor)), style),
    )
  }
  /** Gives the color painted where an element stands, with nothing on it. */
  const groundOf = (element: Element | null): Color =>
    seenOn(element, [0, 0, 0, 0])
  /** Gives the color a text or a line of an element is seen in. */
  const seenIn = (color: string, element: Element): Color =>
    seenOn(element, colorOf(color))
  /** Gives how wide a lower border is painted: 0 without a style that draws one, and in a color nobody sees. */
  const paintedEdgePx = ({
    borderBottomColor,
    borderBottomStyle,
    borderBottomWidth,
  }: CSSStyleDeclaration): number =>
    ['none', 'hidden'].includes(borderBottomStyle) ||
    colorOf(borderBottomColor)[3] === 0
      ? 0
      : parseFloat(borderBottomWidth)
  const luminanceOf = (color: Color): number => {
    const linear = (channel: number): number =>
      channel / 255 <= 0.04045
        ? channel / 255 / 12.92
        : ((channel / 255 + 0.055) / 1.055) ** 2.4
    return (
      0.2126 * linear(color[0]) +
      0.7152 * linear(color[1]) +
      0.0722 * linear(color[2])
    )
  }
  const ratioOf = (first: Color, second: Color): number => {
    const [low = 0, high = 0] = [luminanceOf(first), luminanceOf(second)].sort(
      (one, other) => one - other,
    )
    return Math.floor(((high + 0.05) / (low + 0.05)) * 100) / 100
  }
  const isShown = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect()
    return (
      width > 1 &&
      height > 1 &&
      element.checkVisibility({ visibilityProperty: true })
    )
  }
  const nameOf = (element: Element): string =>
    [
      element.tagName.toLowerCase(),
      element.id && `#${element.id}`,
      ...[...element.classList].map((name) => `.${name}`),
    ].join('')
  // An open dialog is all a learner can use; the page behind it is dimmed.
  const page = document.querySelector('dialog[open]') ?? document.body
  /** Lists what paints text: the elements with a text of their own, and the fields, each with the color of its words. */
  const texts = [page, ...page.querySelectorAll('*')].flatMap((element) => {
    const style = getComputedStyle(element)
    const hasOwnText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    )
    if (element instanceof HTMLInputElement)
      return element.type === 'search'
        ? [
            {
              element,
              words: element.placeholder,
              color: getComputedStyle(element, '::placeholder').color,
            },
          ]
        : []
    return hasOwnText &&
      !['SCRIPT', 'STYLE', 'OPTION'].includes(element.tagName)
      ? [
          {
            element,
            words: element.textContent ?? '',
            color: element instanceof SVGElement ? style.fill : style.color,
          },
        ]
      : []
  })
  /** Says whether a text belongs to a control that cannot be used and is faded for it; the row a figure stands at cannot be pressed either, but is read. */
  const isFadedOut = (element: Element): boolean => {
    const unusable = element.closest(':disabled,[aria-disabled=true]')
    return unusable !== null && Number(getComputedStyle(unusable).opacity) < 1
  }
  const measured = texts.filter(
    ({ element }) => isShown(element) && !isFadedOut(element),
  )
  const faintTexts = measured.flatMap(({ element, words, color }) => {
    const ratio = ratioOf(seenIn(color, element), groundOf(element))
    return ratio < 4.5
      ? [`${nameOf(element)} “${words.trim().slice(0, 40)}” ${ratio}`]
      : []
  })
  const controls = [
    ...page.querySelectorAll<HTMLElement>(
      'button, input, select, summary, [tabindex="0"]',
    ),
  ].filter((control) => isShown(control) && !control.matches(':disabled'))
  const faintRings = controls.flatMap((control) => {
    control.focus({ preventScroll: true, focusVisible: true })
    const { outlineStyle, outlineWidth, outlineColor, outlineOffset } =
      getComputedStyle(control)
    // A ring inside the control is seen against the control's own ground, any other against what is around it.
    const around = groundOf(
      parseFloat(outlineOffset) < 0 ? control : control.parentElement,
    )
    const ratio =
      outlineStyle === 'none' || parseFloat(outlineWidth) < 1
        ? 0
        : ratioOf(seenIn(outlineColor, control), around)
    control.blur()
    return ratio < 3 ? [`${nameOf(control)} ${ratio}`] : []
  })
  /** The shapes to be seen, each with what it stands on. */
  const shapes = [
    ...[...page.querySelectorAll('.operation-mark')].map((mark) => ({
      element: mark,
      style: getComputedStyle(mark),
      host: mark.parentElement,
    })),
    ...[...page.querySelectorAll('.replay-figure ol > li.figure-lit')].map(
      (step) => ({
        element: step,
        style: getComputedStyle(step, '::before'),
        host: step,
      }),
    ),
  ].filter(({ element }) => isShown(element))
  const faintShapes = shapes.flatMap(({ element, style, host }) => {
    const ground = colorOf(style.backgroundColor)
    const painted =
      paintedEdgePx(style) > 0
        ? [ground, over(colorOf(style.borderBottomColor), ground)]
        : [ground]
    const ratio = Math.max(
      ...painted.map((color) =>
        ratioOf(seenOn(host, faded(color, style)), groundOf(host)),
      ),
    )
    return ratio < 3 ? [`${nameOf(element)} ${ratio}`] : []
  })
  /** Says whether an element, or the number in front of it, is marked by its form: a line, a bar, a thicker border or bold words. */
  const isMarkedByForm = (element: Element): boolean =>
    [element, ...element.querySelectorAll('*')].some((part) =>
      [getComputedStyle(part), getComputedStyle(part, '::before')].some(
        (style) =>
          style.textDecorationLine.includes('underline') ||
          Number(style.fontWeight) >= 700 ||
          style.boxShadow !== 'none' ||
          paintedEdgePx(style) >= 2 ||
          (style.outlineStyle !== 'none' &&
            parseFloat(style.outlineWidth) >= 2),
      ),
    )
  const colorOnlyMarks = [
    ...page.querySelectorAll(
      '[aria-current=true], [aria-pressed=true], .figure-lit, .current-step:not(path)',
    ),
  ]
    .filter((mark) => isShown(mark) && !isMarkedByForm(mark))
    .map(nameOf)
  return {
    textCount: measured.length,
    faintTexts,
    faintRings,
    faintShapes,
    colorOnlyMarks,
    moving: document
      .getAnimations()
      .filter(({ playState }) => playState === 'running').length,
  }
}
