import type * as vscode from 'vscode'

/** One row of a Codebook tree view as plain data. */
export type TreeRow = {
  /** Stays the same across refreshes, so the editor keeps the selection. */
  id: string
  label: string
  /** What a screen reader says, where the label and the description do not tell enough without the text above the rows. */
  accessibleName?: string
  description?: string
  tooltip?: string
  /** A theme icon's id (a codicon). */
  icon: string
  command?: { command: string; arguments?: string[] }
  /** The keys of the row's actions; the manifest shows each on the rows whose context value names it. */
  actions: readonly string[]
}

/**
 * Turns a row of a Codebook tree view into the editor's tree item; the LLM Wiki view and the Learning Library call it for every row the editor asks for.
 * @param editor - The editor's tree classes.
 * @param rowId - The id the editor asks for.
 * @param rows - The rows shown now.
 * @returns The item; an item with the id alone for a row of an earlier list, which the editor can still ask for.
 * @example treeItemOfRow(vscode, 'wiki', model.rows).contextValue // => '[update][refresh]'
 */
export function treeItemOfRow(
  editor: Pick<
    typeof vscode,
    'ThemeIcon' | 'TreeItem' | 'TreeItemCollapsibleState'
  >,
  rowId: string,
  rows: readonly TreeRow[],
): vscode.TreeItem {
  const row = rows.find((candidate) => candidate.id === rowId)
  const item = new editor.TreeItem(
    row?.label ?? rowId,
    editor.TreeItemCollapsibleState.None,
  )
  if (!row) return item
  item.id = row.id
  item.description = row.description
  item.tooltip = row.tooltip
  // A string tooltip would be read as the accessible name, so the name is set apart: the label, then the description.
  item.accessibilityInformation = {
    label:
      row.accessibleName ??
      (row.description ? `${row.label}, ${row.description}` : row.label),
  }
  item.iconPath = new editor.ThemeIcon(row.icon)
  item.contextValue = row.actions.map((key) => `[${key}]`).join('')
  if (row.command)
    item.command = {
      command: row.command.command,
      title: row.label,
      arguments: row.command.arguments,
    }
  return item
}
