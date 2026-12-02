/**
 * Server-action access policy: the declared guard for every exported `'use server'` action.
 *
 * This is the single list of "what each function requires". `actionPolicy.test.ts` keeps it honest:
 * it fails when an action is added without an entry here, when an entry goes stale, and when an
 * action's source no longer references the permission its entry declares (specs/29 AC-PERM-006). A new
 * feature therefore can't ship without someone deciding which permission guards it.
 *
 * Keys are `<file under app/>#<exported function>`.
 */
import type { PermissionKey, Scope } from './access'

export type ActionGuard =
  /**
   * Requires v2 permission `perm` (and every `also`) reaching at least `min` (default everyone).
   * `min: 'team'` means the action also checks the resource is in the person's team (e.g. a project
   * they manage) when their scope is `team`.
   */
  | { perm: PermissionKey; min?: Scope; also?: PermissionKey[]; feature: string }
  /** The actor's own time/expenses (track_own_time), or someone else's via view_edit_others_time. */
  | { self: true; feature: string }
  /** Only touches rows the signed-in user owns (or, for saved reports, an account admin). */
  | { owner: true; feature: string }
  /** No sign-in: public invoice links, or a pure redirect to a page that gates itself. */
  | { public: true; feature: string }

export const ACTION_POLICY: Record<string, ActionGuard> = {
  // ── Clients ──
  'clients/actions.ts#createClientAction': { perm: 'clients.manage', feature: 'Create a client' },
  'clients/actions.ts#updateClientAction': { perm: 'clients.manage', feature: 'Edit a client' },
  'clients/actions.ts#saveContactAction': { perm: 'clients.manage', feature: 'Add/edit a client contact' },
  'clients/actions.ts#deleteContactAction': { perm: 'clients.manage', feature: 'Delete a client contact' },
  'clients/actions.ts#toggleInvoiceRecipientAction': { perm: 'clients.manage', feature: 'Toggle invoice recipient' },
  'clients/actions.ts#setClientArchivedAction': { perm: 'clients.manage', feature: 'Archive/restore a client' },

  // ── Projects (Project Managers: only projects they manage) ──
  'projects/actions.ts#createProjectAction': { perm: 'projects.create', feature: 'Create a project' },
  'projects/actions.ts#updateProjectAction': { perm: 'projects.edit', min: 'team', feature: 'Edit a project' },
  'projects/actions.ts#assignUserToProjectAction': { perm: 'projects.edit', min: 'team', feature: 'Add a person to a project' },
  'projects/actions.ts#toggleProjectManagerAction': { perm: 'projects.edit', min: 'team', feature: 'Make someone a project manager' },
  'projects/actions.ts#unassignUserFromProjectAction': { perm: 'projects.edit', min: 'team', feature: 'Remove a person from a project' },
  'projects/actions.ts#setProjectArchivedAction': { perm: 'projects.edit', min: 'team', feature: 'Archive/restore a project' },
  'projects/actions.ts#setProjectUserRateAction': { perm: 'projects.edit', min: 'team', also: ['rates.billable.set'], feature: 'Set a person’s project rate' },
  'projects/actions.ts#addTaskToProjectAction': { perm: 'projects.edit', min: 'team', feature: 'Add a task to a project' },
  'projects/actions.ts#removeTaskFromProjectAction': { perm: 'projects.edit', min: 'team', feature: 'Remove a task from a project' },
  'projects/actions.ts#toggleProjectTaskBillableAction': { perm: 'projects.edit', min: 'team', feature: 'Toggle a project task billable' },
  'projects/actions.ts#setProjectTaskRateAction': { perm: 'projects.edit', min: 'team', also: ['rates.billable.set'], feature: 'Set a project task rate' },

  // ── Tasks ──
  'tasks/actions.ts#createTaskAction': { perm: 'tasks.manage', feature: 'Create a task' },
  'tasks/actions.ts#updateTaskAction': { perm: 'tasks.manage', feature: 'Edit a task' },
  'tasks/actions.ts#setTaskArchivedAction': { perm: 'tasks.manage', feature: 'Archive/restore a task' },

  // ── Time & expenses ──
  'timesheet/actions.ts#logTimeAction': { self: true, feature: 'Log time' },
  'timesheet/actions.ts#startTimerAction': { self: true, feature: 'Start a timer' },
  'timesheet/actions.ts#stopTimerAction': { self: true, feature: 'Stop a timer' },
  'timesheet/actions.ts#updateTimeEntryAction': { self: true, feature: 'Edit a time entry' },
  'timesheet/actions.ts#deleteTimeEntryAction': { self: true, feature: 'Delete a time entry' },
  'expenses/actions.ts#createExpenseAction': { self: true, feature: 'Record an expense' },
  'expenses/actions.ts#updateExpenseAction': { self: true, feature: 'Edit an expense' },
  'expenses/actions.ts#deleteExpenseAction': { self: true, feature: 'Delete an expense' },
  'expenses/actions.ts#createCategoryAction': { perm: 'settings.account', feature: 'Create an expense category' },

  // ── Team ──
  'team/actions.ts#createPersonAction': { perm: 'people.manage', feature: 'Add a person' },
  'team/actions.ts#updatePersonBasicAction': { perm: 'people.edit_basic', feature: 'Edit a person’s basic info' },
  'team/actions.ts#updatePersonPermissionsAction': { perm: 'people.permissions', feature: 'Change a person’s permissions' },
  'team/actions.ts#updatePersonSecurityAction': { perm: 'people.security', feature: 'Change a person’s sign-in details' },
  'team/actions.ts#updatePersonAction': { perm: 'people.manage', also: ['people.permissions', 'people.security'], feature: 'Edit a person' },
  'team/actions.ts#setPersonArchivedAction': { perm: 'people.manage', feature: 'Archive/restore a person' },
  'team/actions.ts#setAssignedToAllAction': { perm: 'people.manage', feature: 'Assign a person to all projects' },
  'team/actions.ts#assignProjectToPersonAction': { perm: 'people.manage', feature: 'Assign projects to a person' },
  'team/actions.ts#unassignProjectFromPersonAction': { perm: 'people.manage', feature: 'Remove a person from a project' },
  'team/actions.ts#toggleManagesProjectAction': { perm: 'people.manage', feature: 'Make a person manage a project' },
  'team/actions.ts#addPersonRateAction': { perm: 'rates.billable.set', feature: 'Add a person’s billable/cost rate' },
  'team/actions.ts#assignPeopleToManagerAction': { perm: 'people.assign_managers', feature: 'Assign people to a manager' },
  'team/actions.ts#removeAssignedPersonAction': { perm: 'people.assign_managers', feature: 'Remove a manager’s assigned person' },
  'team/actions.ts#togglePinAction': { owner: true, feature: 'Pin a teammate on my Team view' },

  // ── Invoices, payments, estimates, retainers, recurring ──
  'invoices/actions.ts#openGeneratePickerAction': { public: true, feature: 'Open the generate-invoice picker (redirect only)' },
  'invoices/actions.ts#recordPaymentAction': { perm: 'invoices.payments', feature: 'Record a payment' },
  'invoices/actions.ts#deletePaymentAction': { perm: 'invoices.payments', feature: 'Delete a payment' },
  'invoices/actions.ts#generateInvoiceAction': { perm: 'invoices.edit', feature: 'Generate an invoice from time' },
  'invoices/actions.ts#sendInvoiceAction': { perm: 'invoices.send', feature: 'Send an invoice' },
  'invoices/actions.ts#markDraftAction': { perm: 'invoices.send', feature: 'Return an invoice to draft' },
  'invoices/actions.ts#writeOffInvoiceAction': { perm: 'invoices.payments', feature: 'Write off an invoice' },
  'invoices/actions.ts#reopenInvoiceAction': { perm: 'invoices.payments', feature: 'Reopen an invoice' },
  'invoices/actions.ts#copyToXeroAction': { perm: 'invoices.send', feature: 'Copy an invoice to Xero' },
  'invoices/actions.ts#resendInvoiceAction': { perm: 'invoices.send', feature: 'Resend an invoice' },
  'invoices/actions.ts#sendReminderAction': { perm: 'invoices.send', feature: 'Send a payment reminder' },
  'invoices/actions.ts#duplicateInvoiceAction': { perm: 'invoices.edit', feature: 'Duplicate an invoice' },
  'invoices/actions.ts#deleteInvoiceAction': { perm: 'invoices.delete', feature: 'Delete an invoice' },
  'invoices/[id]/edit/actions.ts#saveInvoiceAction': { perm: 'invoices.edit', feature: 'Edit an invoice' },
  'invoices/[id]/edit/actions.ts#createBlankInvoiceAction': { perm: 'invoices.edit', feature: 'Create a blank invoice' },
  'estimates/actions.ts#createEstimateAction': { perm: 'estimates.manage', feature: 'Create an estimate' },
  'estimates/actions.ts#sendEstimateAction': { perm: 'estimates.manage', feature: 'Send an estimate' },
  'estimates/actions.ts#setEstimateStatusAction': { perm: 'estimates.manage', feature: 'Accept/decline an estimate' },
  'estimates/actions.ts#convertEstimateAction': { perm: 'estimates.manage', feature: 'Convert an estimate to an invoice' },
  'estimates/actions.ts#deleteEstimateAction': { perm: 'estimates.manage', feature: 'Delete an estimate' },
  'retainers/actions.ts#createRetainerAction': { perm: 'retainers.manage', feature: 'Create a retainer' },
  'retainers/actions.ts#addDepositAction': { perm: 'retainers.manage', feature: 'Add a retainer deposit' },
  'retainers/actions.ts#applyDrawdownAction': { perm: 'retainers.manage', feature: 'Draw down a retainer' },
  'retainers/actions.ts#archiveRetainerAction': { perm: 'retainers.manage', feature: 'Archive a retainer' },
  'recurring/actions.ts#createRecurringAction': { perm: 'recurring.manage', feature: 'Create a recurring invoice' },
  'recurring/actions.ts#updateRecurringAction': { perm: 'recurring.manage', feature: 'Edit a recurring invoice' },
  'recurring/actions.ts#createRecurringFromInvoiceAction': { perm: 'recurring.manage', feature: 'Make an invoice recurring' },
  'recurring/actions.ts#generateDueAction': { perm: 'recurring.manage', feature: 'Generate due recurring invoices' },
  'recurring/actions.ts#toggleRecurringStatusAction': { perm: 'recurring.manage', feature: 'Pause/resume a recurring invoice' },
  'recurring/actions.ts#updateRecurringLimitAction': { perm: 'recurring.manage', feature: 'Change a recurring invoice limit' },
  'recurring/actions.ts#deleteRecurringAction': { perm: 'recurring.manage', feature: 'Delete a recurring invoice' },
  'i/[token]/actions.ts#startStripeCheckoutAction': { public: true, feature: 'Client pays an invoice online (public link)' },

  // ── Invoice configuration (an account setting) ──
  'invoices/configure/actions.ts#saveLabelsAction': { perm: 'settings.invoice_config', feature: 'Edit invoice field labels' },
  'invoices/configure/actions.ts#resetLabelsAction': { perm: 'settings.invoice_config', feature: 'Reset invoice field labels' },
  'invoices/configure/actions.ts#saveMessageAction': { perm: 'settings.invoice_config', feature: 'Edit invoice email messages' },
  'invoices/configure/actions.ts#addItemTypeAction': { perm: 'settings.invoice_config', feature: 'Add an invoice item type' },
  'invoices/configure/actions.ts#deleteItemTypeAction': { perm: 'settings.invoice_config', feature: 'Delete an invoice item type' },
  'invoices/configure/actions.ts#addSenderAction': { perm: 'settings.invoice_config', feature: 'Add an invoice sender' },
  'invoices/configure/actions.ts#setDefaultSenderAction': { perm: 'settings.invoice_config', feature: 'Set the default invoice sender' },
  'invoices/configure/actions.ts#deleteSenderAction': { perm: 'settings.invoice_config', feature: 'Delete an invoice sender' },

  // ── Reports ──
  'reports/saved/actions.ts#createSavedReport': { owner: true, feature: 'Save a report' },
  'reports/saved/actions.ts#editSavedReport': { owner: true, feature: 'Rename/share a saved report' },
  'reports/saved/actions.ts#updateSavedReportParams': { owner: true, feature: 'Update a saved report' },
  'reports/saved/actions.ts#duplicateSavedReport': { owner: true, feature: 'Duplicate a saved report' },
  'reports/saved/actions.ts#setSavedReportArchived': { owner: true, feature: 'Archive a saved report' },
  'reports/saved/actions.ts#deleteSavedReport': { owner: true, feature: 'Delete a saved report' },

  // ── Settings ──
  'settings/actions.ts#updatePreferencesAction': { perm: 'settings.account', feature: 'Edit account preferences' },
  'settings/actions.ts#updateModulesAction': { perm: 'settings.account', feature: 'Turn modules on/off' },
  'settings/actions.ts#createCategoryAction': { perm: 'settings.account', feature: 'Create an expense category' },
  'settings/actions.ts#updateAppearanceAction': { perm: 'settings.account', feature: 'Edit appearance' },
  'settings/actions.ts#toggleCategoryAction': { perm: 'settings.account', feature: 'Archive an expense category' },
  'settings/activity-log/actions.ts#runChecksNowAction': { perm: 'settings.integrations', feature: 'Run integration health checks' },
  'settings/entities/actions.ts#updateEntityBrandingAction': { perm: 'settings.companies', feature: 'Edit a company’s branding' },
  'settings/entities/actions.ts#addEntityAction': { perm: 'settings.companies', feature: 'Add a company' },
  'settings/entities/actions.ts#setDefaultEntityAction': { perm: 'settings.companies', feature: 'Set the default company' },
  'settings/entities/actions.ts#setEntityActiveAction': { perm: 'settings.companies', feature: 'Archive a company' },
  'settings/integrations/actions.ts#saveIntegrationAction': { perm: 'settings.integrations', feature: 'Connect an integration' },
  'settings/integrations/actions.ts#importAsanaAction': { perm: 'settings.integrations', feature: 'Import from Asana' },
  'settings/integrations/actions.ts#disconnectIntegrationAction': { perm: 'settings.integrations', feature: 'Disconnect an integration' },
  'settings/migrate/actions.ts#saveHarvestCredsAction': { perm: 'settings.data', feature: 'Save Harvest credentials' },
  'settings/migrate/actions.ts#createBackupSnapshotAction': { perm: 'settings.data', feature: 'Start a Harvest backup' },
  'settings/migrate/actions.ts#backupBatchAction': { perm: 'settings.data', feature: 'Run a Harvest backup batch' },
  'settings/migrate/actions.ts#discardBackupAction': { perm: 'settings.data', feature: 'Discard a Harvest backup' },
  'settings/migrate/actions.ts#importBatchAction': { perm: 'settings.data', feature: 'Import a Harvest batch' },
  'settings/tokens/actions.ts#createApiTokenAction': { owner: true, feature: 'Create my API token' },
  'settings/tokens/actions.ts#revokeApiTokenAction': { owner: true, feature: 'Revoke my API token' },
  'settings/tokens/actions.ts#revokeOAuthGrantAction': { owner: true, feature: 'Revoke an app I authorized' },
}
