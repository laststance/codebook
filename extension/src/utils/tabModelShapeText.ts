import type { TabGroup } from 'vscode'

import { tabTargetText } from './sameTabTarget'

/**
 * Writes the shape of a tab model as one text: each group's column and the tabs it holds, in order ({@link tabTargetText}), so {@link ApplicationEditorGroup.changeActiveEditorGroupLock} can tell the whole tab model of a lock change, which alters nothing else, from one that came with a group or a tab that opened, closed or moved meanwhile (Cursor 3.29.9 sends one right after each tab it reports); it asks after each tab and group change while its command runs (Cycle 0158 review, pass 2).
 * New objects of the same groups and tabs (Cursor's rebuild), a tab's dirty or preview state, the tab a group shows and the group the editor names write the same text.
 * @param groups - Every group of the tab model (`vscode.window.tabGroups.all`).
 * @returns The text: one entry per group, its column first and then its tabs' texts.
 * @example
 * tabModelShapeText([emptyGroup]) === tabModelShapeText([sameGroupWithTerminal]) // => false: a terminal's tab opened
 * tabModelShapeText([emptyGroup]) === tabModelShapeText([newObjectOfEmptyGroup]) // => true: the same model, rebuilt
 */
export function tabModelShapeText(
  groups: readonly Pick<TabGroup, 'viewColumn' | 'tabs'>[],
): string {
  return JSON.stringify(
    groups.map((group) => [group.viewColumn, ...group.tabs.map(tabTargetText)]),
  )
}
