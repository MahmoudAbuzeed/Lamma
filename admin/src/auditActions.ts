/**
 * The action strings the API writes to the audit log. The backend keeps no enum of them: each is a
 * literal passed to AuditService.log, so a new one has to be added here by hand. The API filters
 * with startsWith, which makes a group's prefix (e.g. `report.`) select the whole group.
 */
export const AUDIT_ACTION_GROUPS: Array<{ label: string; prefix: string; actions: string[] }> = [
  { label: 'Admin console', prefix: 'admin.', actions: ['admin.update_user', 'admin.set_flag'] },
  {
    label: 'Curation',
    prefix: 'curation.',
    actions: [
      'curation.moderate',
      'curation.pick.curator',
      'curation.pick.editor',
      'curation.pick.featured',
      'curation.assign_curator',
      'curation.assign_editor',
      'curation.apply',
    ],
  },
  {
    label: 'Reports',
    prefix: 'report.',
    actions: ['report.dismiss', 'report.unlist', 'report.remove', 'report.ban_user', 'report.delete_comment'],
  },
  {
    label: 'Subscriptions and billing',
    prefix: 'subscription.',
    actions: [
      'subscription.grant_days',
      'subscription.activated',
      'subscription.cancel',
      'subscription.transferred',
      'subscription.pass_refunded',
      'billing.payments_preview',
    ],
  },
  {
    label: 'AI packs',
    prefix: 'ai.',
    actions: ['ai.pack_generated', 'ai.pack_failed', 'ai.pack_retracted', 'ai.pack_quiz_removed'],
  },
  { label: 'Quizzes', prefix: 'quiz.', actions: ['quiz.alias_added', 'quiz.dispute_rejected'] },
  {
    label: 'Accounts',
    prefix: 'user.',
    actions: [
      'user.register',
      'user.email_verified',
      'user.login',
      'user.login_failed',
      'user.account_locked',
      'user.logout',
      'user.logout_all',
      'user.deleted',
    ],
  },
];
