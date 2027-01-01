import { t } from '../i18n';

export type PushKind =
  | 'invite'
  | 'room_opened_by_friend'
  | 'match_starting'
  | 'friend_request'
  | 'friend_accepted'
  | 'friend_joined_app'
  | 'pack_ready'
  | 'pack_failed'
  | 'quiz_approved'
  | 'quiz_declined'
  | 'moderation_warning'
  | 'join_request'
  | 'join_request_approved'
  | 'room_call'
  | 'head_to_head_reset_request'
  | 'head_to_head_reset_done'
  | 'dare_beaten'
  | 'dare_kept'
  | 'dare_tied'
  | 'generic';

export type PushVars = Record<string, string | number | null | undefined>;

export interface PushMessage {
  kind: PushKind;
  /** `{name}` and friends for the catalogue text; `title`/`body` for `generic`. */
  vars?: PushVars;
  /** Verbatim body such as the room title; the catalogue body when absent. */
  bodyOverride?: string;
  data?: Record<string, string>;
}

type CatalogueKind = Exclude<PushKind, 'generic'>;

/** Title and body in the recipient's locale; nulls fall back to "your friend". */
export function renderPush(
  locale: unknown,
  msg: PushMessage,
): { title: string; body: string } {
  const given = Object.fromEntries(
    Object.entries(msg.vars ?? {}).filter(
      (entry): entry is [string, string | number] =>
        entry[1] !== null && entry[1] !== undefined && entry[1] !== '',
    ),
  );
  if (msg.kind === 'generic') {
    return {
      title: String(given.title ?? ''),
      body: msg.bodyOverride ?? String(given.body ?? ''),
    };
  }
  const kind: CatalogueKind = msg.kind;
  const vars = { name: t(locale, 'push.fallback_friend'), ...given };
  return {
    title: t(locale, `push.${kind}.title`, vars),
    body: msg.bodyOverride ?? t(locale, `push.${kind}.body`, vars),
  };
}
