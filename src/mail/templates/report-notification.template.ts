import { escapeHtml, lede, steps } from '../mail-layout';
import type { BuiltTemplate } from './types';

export interface ReportNotice {
  targetType: string;
  /** What the report points at, in words: a title or a name. */
  target: string | null;
  reason: string;
  details?: string | null;
  reporter: string | null;
}

const REASONS: Record<string, string> = {
  wrong_answer: 'wrong answer',
  offensive: 'offensive',
  copyright: 'copyright',
  spam: 'spam',
  cheating: 'cheating',
  harassment: 'harassment',
  other: 'other',
};

/** The team's own notice of a player's report; always English. */
export function reportNotificationTemplate(
  report: ReportNotice,
  now = new Date(),
): BuiltTemplate {
  const kind = report.targetType.toLowerCase();
  const reason = REASONS[report.reason] ?? report.reason;
  const when = `${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const target = report.target ?? `a ${kind}`;
  const reporter = report.reporter ?? 'a player';
  const isRoom = report.targetType === 'ROOM';
  const next = isRoom
    ? 'While the room is open, a super admin can watch it from Live Rooms: within 2 hours of the report, for 30 minutes.'
    : 'Open Reports in the Lamma admin pages to answer it.';
  return {
    scene: 'oops',
    subject: `🚩 Lamma report: ${kind}, ${reason}`,
    preheader: `${escapeHtml(reporter)} reported a ${escapeHtml(kind)}.`,
    quip: 'A player needs the team.',
    title: `New ${escapeHtml(kind)} report`,
    body: [
      lede(escapeHtml(next)),
      steps('en', [
        { emoji: '🎯', text: escapeHtml(target) },
        { emoji: '🚩', text: escapeHtml(reason) },
        ...(report.details
          ? [{ emoji: '💬', text: escapeHtml(report.details) }]
          : []),
        { emoji: '👤', text: `Reported by ${escapeHtml(reporter)}` },
        { emoji: '🕒', text: when },
      ]),
    ].join('\n'),
    text: `New ${kind} report on Lamma\nAbout: ${target}\nReason: ${reason}\n${report.details ? `Details: ${report.details}\n` : ''}Reported by: ${reporter}\nAt: ${when}\n${next}`,
  };
}
