/**
 * The look of the keyboard help's tooltip and of every framed key, the same in the editor's pages and in the served Wiki: an editor gives its hover colors, the Wiki its panel colors.
 * Used by the styles of the editor's pages ({@link STUDY_STYLES}) and by the script of the served Wiki ({@link startDeepWikiReader}).
 */
export const SHORTCUT_TOOLTIP_STYLES =
  '[data-shortcut-help] kbd,.shortcut-row kbd,.shortcut-tooltip kbd{display:inline-block;box-sizing:border-box;min-width:20px;padding:0 5px;border:1px solid color-mix(in srgb,currentColor 65%,transparent);border-radius:4px;background:none;box-shadow:none;color:inherit;font:inherit;line-height:18px;text-align:center;white-space:nowrap}' +
  '.shortcut-tooltip{position:fixed;z-index:1000;left:0;top:0;box-sizing:border-box;width:max-content;max-width:min(320px,100vw - 16px);margin:0;padding:6px 10px;border:1px solid var(--vscode-editorHoverWidget-border,var(--border,#777));border-radius:6px;background:var(--vscode-editorHoverWidget-background,var(--panel-2,#333));color:var(--vscode-editorHoverWidget-foreground,var(--text,#fff));font-size:12px;line-height:18px;text-align:left;pointer-events:none}' +
  '.shortcut-tooltip>div{display:flex;align-items:center;gap:4px;break-inside:avoid;padding:1px 0}.shortcut-tooltip span{flex:1;margin-right:4px}.shortcut-tooltip kbd{flex:none}' +
  '.shortcut-tooltip-wide{width:min(700px,100vw - 16px);max-width:none;columns:3 180px;column-gap:16px}.shortcut-tooltip-wide>div:not(:has(kbd)){column-span:all}'
