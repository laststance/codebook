import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link ApplicationRegistration} reads, writes and calls on the workspace it was cut out of.
 *
 * Every member forwards to the live {@link StudyWorkspace} member at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createApplicationRegistrationHost}.
 */
export interface ApplicationRegistrationHost {
  readonly editorGroupIdentities: StudyWorkspace['editorGroupIdentities']
  readonly confirmInitialAppRegistration: StudyWorkspace['confirmInitialAppRegistration']
  readonly isCodebookPaneInput: StudyWorkspace['isCodebookPaneInput']
  readonly retainsApplicationSourceReceipt: StudyWorkspace['retainsApplicationSourceReceipt']
}

/**
 * Gives {@link ApplicationRegistration} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read, write and call the workspace's members by name.
 * @example
 * private readonly applicationRegistrationHost = createApplicationRegistrationHost(this)
 */
export function createApplicationRegistrationHost(
  workspace: StudyWorkspace,
): ApplicationRegistrationHost {
  return {
    get editorGroupIdentities() {
      return workspace['editorGroupIdentities']
    },
    confirmInitialAppRegistration: (...args): void =>
      workspace['confirmInitialAppRegistration'](...args),
    isCodebookPaneInput: (...args) => workspace['isCodebookPaneInput'](...args),
    retainsApplicationSourceReceipt: (...args) =>
      workspace['retainsApplicationSourceReceipt'](...args),
  }
}
