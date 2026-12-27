/**
 * The colors of the four supported editor themes, as the editor writes them into a webview: every color Codebook's pages read, a color the theme leaves out absent, as in the editor. Used by the tests that measure the pages' contrast in Chrome (shortcutTooltip.test.ts and `scripts/study-bootstrap-qa.mjs`).
 * Resolved from the theme files of VS Code 1.151.1 and, for a color a theme does not name, the default in VS Code's color registry (commit 99a3a61ca15f). A change of the themes needs them read again.
 */
export const EDITOR_THEMES = {
  'Dark Modern': {
    bodyClass: 'vscode-dark',
    colors: {
      '--vscode-foreground': '#cccccc',
      '--vscode-descriptionForeground': '#9d9d9d',
      '--vscode-focusBorder': '#0078d4',
      '--vscode-textLink-foreground': '#4daafc',
      '--vscode-textLink-activeForeground': '#4daafc',
      '--vscode-editor-background': '#1f1f1f',
      '--vscode-editor-foreground': '#cccccc',
      '--vscode-panel-border': '#2b2b2b',
      '--vscode-button-background': '#0078d4',
      '--vscode-button-foreground': '#ffffff',
      '--vscode-button-border': 'rgba(255, 255, 255, 0.102)',
      '--vscode-list-hoverBackground': '#2a2d2e',
      '--vscode-button-secondaryForeground': '#cccccc',
      '--vscode-button-secondaryBackground': 'rgba(0, 0, 0, 0)',
      '--vscode-terminal-ansiRed': '#cd3131',
      '--vscode-input-background': '#313131',
      '--vscode-input-foreground': '#cccccc',
      '--vscode-input-border': '#3c3c3c',
      '--vscode-dropdown-background': '#313131',
      '--vscode-dropdown-foreground': '#cccccc',
      '--vscode-dropdown-border': '#3c3c3c',
      '--vscode-editorWarning-foreground': '#cca700',
      '--vscode-editorError-foreground': '#f14c4c',
      '--vscode-editorHoverWidget-background': '#202020',
      '--vscode-editorHoverWidget-foreground': '#cccccc',
      '--vscode-editorHoverWidget-border': 'rgba(204, 204, 204, 0.2)',
      '--vscode-keybindingLabel-background': 'rgba(128, 128, 128, 0.169)',
      '--vscode-keybindingLabel-foreground': '#cccccc',
    },
  },
  'Light Modern': {
    bodyClass: 'vscode-light',
    colors: {
      '--vscode-foreground': '#3b3b3b',
      '--vscode-descriptionForeground': '#3b3b3b',
      '--vscode-focusBorder': '#005fb8',
      '--vscode-textLink-foreground': '#005fb8',
      '--vscode-textLink-activeForeground': '#005fb8',
      '--vscode-editor-background': '#ffffff',
      '--vscode-editor-foreground': '#3b3b3b',
      '--vscode-panel-border': '#e5e5e5',
      '--vscode-button-background': '#005fb8',
      '--vscode-button-foreground': '#ffffff',
      '--vscode-button-border': 'rgba(0, 0, 0, 0.102)',
      '--vscode-list-hoverBackground': '#f2f2f2',
      '--vscode-button-secondaryForeground': '#3b3b3b',
      '--vscode-button-secondaryBackground': '#e5e5e5',
      '--vscode-terminal-ansiRed': '#cd3131',
      '--vscode-input-background': '#ffffff',
      '--vscode-input-foreground': '#3b3b3b',
      '--vscode-input-border': '#cecece',
      '--vscode-dropdown-background': '#ffffff',
      '--vscode-dropdown-foreground': '#3b3b3b',
      '--vscode-dropdown-border': '#cecece',
      '--vscode-editorWarning-foreground': '#bf8803',
      '--vscode-editorError-foreground': '#e51400',
      '--vscode-editorHoverWidget-background': '#f8f8f8',
      '--vscode-editorHoverWidget-foreground': '#3b3b3b',
      '--vscode-editorHoverWidget-border': 'rgba(59, 59, 59, 0.2)',
      '--vscode-keybindingLabel-background': 'rgba(221, 221, 221, 0.4)',
      '--vscode-keybindingLabel-foreground': '#3b3b3b',
    },
  },
  'Dark High Contrast': {
    bodyClass: 'vscode-high-contrast',
    colors: {
      '--vscode-foreground': '#ffffff',
      '--vscode-descriptionForeground': 'rgba(255, 255, 255, 0.7)',
      '--vscode-focusBorder': '#f38518',
      '--vscode-contrastBorder': '#6fc3df',
      '--vscode-textLink-foreground': '#21a6ff',
      '--vscode-textLink-activeForeground': '#21a6ff',
      '--vscode-editor-background': '#000000',
      '--vscode-editor-foreground': '#ffffff',
      '--vscode-panel-border': '#6fc3df',
      '--vscode-button-background': '#000000',
      '--vscode-button-foreground': '#ffffff',
      '--vscode-button-border': '#6fc3df',
      '--vscode-list-hoverBackground': 'rgba(255, 255, 255, 0.102)',
      '--vscode-button-secondaryForeground': '#ffffff',
      '--vscode-terminal-ansiRed': '#cd0000',
      '--vscode-input-background': '#000000',
      '--vscode-input-foreground': '#ffffff',
      '--vscode-input-border': '#6fc3df',
      '--vscode-dropdown-background': '#000000',
      '--vscode-dropdown-foreground': '#ffffff',
      '--vscode-dropdown-border': '#6fc3df',
      '--vscode-editorWarning-foreground': '#ffd370',
      '--vscode-editorError-foreground': '#f48771',
      '--vscode-editorHoverWidget-background': '#0c141f',
      '--vscode-editorHoverWidget-foreground': '#ffffff',
      '--vscode-editorHoverWidget-border': '#6fc3df',
      '--vscode-keybindingLabel-background': 'rgba(0, 0, 0, 0)',
      '--vscode-keybindingLabel-foreground': '#ffffff',
    },
  },
  'Light High Contrast': {
    bodyClass: 'vscode-high-contrast vscode-high-contrast-light',
    colors: {
      '--vscode-foreground': '#292929',
      '--vscode-descriptionForeground': 'rgba(41, 41, 41, 0.7)',
      '--vscode-focusBorder': '#006bbd',
      '--vscode-contrastBorder': '#0f4a85',
      '--vscode-textLink-foreground': '#0f4a85',
      '--vscode-textLink-activeForeground': '#0f4a85',
      '--vscode-editor-background': '#ffffff',
      '--vscode-editor-foreground': '#292929',
      '--vscode-panel-border': '#0f4a85',
      '--vscode-button-background': '#0f4a85',
      '--vscode-button-foreground': '#ffffff',
      '--vscode-button-border': '#0f4a85',
      '--vscode-list-hoverBackground': 'rgba(15, 74, 133, 0.102)',
      '--vscode-button-secondaryForeground': '#292929',
      '--vscode-button-secondaryBackground': '#ffffff',
      '--vscode-terminal-ansiRed': '#cd3131',
      '--vscode-input-background': '#ffffff',
      '--vscode-input-foreground': '#292929',
      '--vscode-input-border': '#0f4a85',
      '--vscode-dropdown-background': '#ffffff',
      '--vscode-dropdown-foreground': '#292929',
      '--vscode-dropdown-border': '#0f4a85',
      '--vscode-editorWarning-foreground': '#895503',
      '--vscode-editorError-foreground': '#b5200d',
      '--vscode-editorHoverWidget-background': '#ffffff',
      '--vscode-editorHoverWidget-foreground': '#292929',
      '--vscode-editorHoverWidget-border': '#0f4a85',
      '--vscode-keybindingLabel-background': 'rgba(0, 0, 0, 0)',
      '--vscode-keybindingLabel-foreground': '#292929',
    },
  },
} as const

/** The name of a supported editor theme, as the editor's list names it. */
export type EditorThemeName = keyof typeof EDITOR_THEMES

/**
 * Writes the expression that gives a page the colors of an editor theme and the class the editor puts on its body, in place of those of the theme before.
 * @param name - The theme.
 * @returns JavaScript to evaluate in the page.
 * @example await page.read(wearTheme('Light Modern'))
 */
export const wearTheme = (name: EditorThemeName): string =>
  `(({ bodyClass, colors }) => {
    const { style } = document.documentElement, { classList } = document.body
    for (const property of [...style]) if (property.startsWith('--vscode-')) style.removeProperty(property)
    for (const [color, value] of Object.entries(colors)) style.setProperty(color, value)
    for (const name of [...classList]) if (name.startsWith('vscode-')) classList.remove(name)
    classList.add(...bodyClass.split(' '))
  })(${JSON.stringify(EDITOR_THEMES[name])})`
