import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type RiddleAnswer } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { GamificationService } from '../gamification/gamification.service';
import { coded } from '../i18n';
import { MediaService } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  checkAnswer,
  revealFor,
  sanitizeDocument,
  type AnswerPayload,
} from '../quiz/quiz-document';
import { USER_SELECT } from '../social/social.service';
import type { AnswerRiddleDto } from './dto/riddles.dto';
import {
  NIGHT_POINTS,
  RIDDLES_FLAG,
  WHERE_REACH_KM,
  nightAt,
  nightOpensAt,
  riddleDocument,
  riddlePoints,
  riddleSeasons,
  type RiddleNight,
  type RiddleSeasonFile,
} from './riddles';

const WEEK_MS = 7 * 86_400_000;
/** XP for a night's full points. */
const XP_PER_NIGHT = 20;
const TOLERANCE = { sliderPct: 0, mapKm: 0, mapReachKm: WHERE_REACH_KM };

interface Season extends RiddleSeasonFile {
  /** The night open now: 0 before the first, `nights.length + 1` after the last. */
  tonight: number;
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class RiddlesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly media: MediaService,
    private readonly gamification: GamificationService,
    private readonly audit: AuditService,
  ) {}

  private async firstNightOf(file: RiddleSeasonFile): Promise<string> {
    const row = await this.prisma.riddleSeason.findUnique({
      where: { slug: file.slug },
    });
    return row ? dayOf(row.firstNight) : file.firstNight;
  }

  /** The season to show: from a week before its first night to a week after its last. */
  private async current(now = new Date()): Promise<Season | null> {
    if (!this.flags.isExplicitlyEnabled(RIDDLES_FLAG)) return null;
    for (const file of riddleSeasons()) {
      const firstNight = await this.firstNightOf(file);
      const count = file.nights.length;
      const from = nightOpensAt(firstNight, 1).getTime() - WEEK_MS;
      const to = nightOpensAt(firstNight, count + 1).getTime() + WEEK_MS;
      if (now.getTime() < from || now.getTime() >= to) continue;
      return { ...file, firstNight, tonight: nightAt(firstNight, count, now) };
    }
    return null;
  }

  private async openSeason(): Promise<Season> {
    const season = await this.current();
    if (!season) throw new NotFoundException(coded('RIDDLES_OFF'));
    return season;
  }

  private nightOf(season: Season, night: number): RiddleNight {
    const n = season.nights.find((x) => x.night === night);
    if (!n || night > season.tonight)
      throw new NotFoundException(coded('RIDDLE_LOCKED'));
    return n;
  }

  /** The month as this player stands in it, or `season: null` while there is none. */
  async month(userId?: string) {
    const season = await this.current();
    if (!season) return { season: null };
    const count = season.nights.length;
    const answers = userId
      ? await this.prisma.riddleAnswer.findMany({
          where: { userId, season: season.slug },
          select: { night: true, isCorrect: true, points: true, late: true },
        })
      : [];
    const mine = new Map(answers.map((a) => [a.night, a]));
    return {
      season: {
        slug: season.slug,
        title: season.title,
        lang: season.lang,
        nights: count,
        tonight:
          season.tonight >= 1 && season.tonight <= count ? season.tonight : 0,
        finished: season.tonight > count,
        firstOpensAt: nightOpensAt(season.firstNight, 1),
        nextOpensAt:
          season.tonight < count
            ? nightOpensAt(season.firstNight, season.tonight + 1)
            : null,
        maxPoints: NIGHT_POINTS,
        serverNow: Date.now(),
      },
      nights: season.nights.map((n) => ({
        night: n.night,
        state:
          n.night > season.tonight
            ? 'locked'
            : n.night === season.tonight
              ? 'open'
              : 'late',
        // What kind a night is stays a surprise until it opens.
        kind: n.night > season.tonight ? null : n.kind,
        answer: mine.has(n.night)
          ? {
              isCorrect: mine.get(n.night)!.isCorrect,
              points: mine.get(n.night)!.points,
              late: mine.get(n.night)!.late,
            }
          : null,
      })),
      me: {
        points: answers.reduce((sum, a) => sum + a.points, 0),
        solved: answers.filter((a) => a.isCorrect).length,
      },
    };
  }

  /** One open night: the riddle without its answer, or with it once this player has answered. */
  async riddle(userId: string, night: number) {
    const season = await this.openSeason();
    const n = this.nightOf(season, night);
    const doc = riddleDocument(season, n);
    const [preload, answer] = await Promise.all([
      this.media.manifestFor(doc),
      this.prisma.riddleAnswer.findUnique({
        where: {
          userId_season_night: { userId, season: season.slug, night },
        },
      }),
    ]);
    return {
      night,
      kind: n.kind,
      lang: season.lang,
      late: night < season.tonight,
      doc: sanitizeDocument(doc),
      preload,
      answer: answer && this.resultOf(season, n, answer),
    };
  }

  private resultOf(season: Season, n: RiddleNight, a: RiddleAnswer) {
    const item = riddleDocument(season, n).items[0];
    return {
      payload: a.payload,
      isCorrect: a.isCorrect,
      points: a.points,
      late: a.late,
      reveal: revealFor(item),
      answer: n.answer,
      emoji: n.emoji ?? null,
      fact: n.fact ?? null,
    };
  }

  /** The player's one answer. Sent again (a lost reply), it gives back what the first one got. */
  async answer(
    user: { id: string; isGuest?: boolean },
    night: number,
    dto: AnswerRiddleDto,
  ) {
    const season = await this.openSeason();
    const n = this.nightOf(season, night);
    const key = { userId: user.id, season: season.slug, night };
    const before = await this.prisma.riddleAnswer.findUnique({
      where: { userId_season_night: key },
    });
    if (before) return this.resultOf(season, n, before);

    const doc = riddleDocument(season, n);
    const payload = this.payloadOf(n, dto);
    const res = checkAnswer(doc, doc.items[0], payload, TOLERANCE);
    const late = night < season.tonight;
    const points = riddlePoints(n.kind, {
      closeness: res.closeness,
      latencyMs: dto.latencyMs ?? Number.POSITIVE_INFINITY,
      late,
    });
    const xp = Math.round((points / NIGHT_POINTS) * XP_PER_NIGHT);
    let row: RiddleAnswer;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const made = await tx.riddleAnswer.create({
          data: {
            ...key,
            payload: payload,
            isCorrect: res.isCorrect,
            points,
            late,
          },
        });
        if (xp)
          await tx.user.update({
            where: { id: user.id },
            data: { xp: { increment: xp } },
          });
        return made;
      });
    } catch (err) {
      // Two taps at once: the first one counts.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )
        return this.resultOf(
          season,
          n,
          await this.prisma.riddleAnswer.findUniqueOrThrow({
            where: { userId_season_night: key },
          }),
        );
      throw err;
    }
    await this.gamification.onRiddle(user.id, !!user.isGuest, xp);
    return this.resultOf(season, n, row);
  }

  /** What the night asks for and nothing else: a malformed answer must not use up the one try. */
  private payloadOf(n: RiddleNight, dto: AnswerRiddleDto): AnswerPayload {
    const { optionId, lat, lng } = dto.payload ?? {};
    if (n.kind === 'where' && lat !== undefined && lng !== undefined)
      return { lat, lng };
    if (n.kind !== 'where' && optionId) return { optionId };
    throw new BadRequestException(coded('RIDDLE_ANSWER_INVALID'));
  }

  /** The month's table: my friends and me, or everyone who keeps a pinned room. */
  async table(userId: string, roomId?: string) {
    const season = await this.openSeason();
    const users = roomId
      ? await this.roomPlayers(userId, roomId)
      : await this.friendsAndMe(userId);
    const sums = await this.prisma.riddleAnswer.groupBy({
      by: ['userId', 'isCorrect'],
      where: { season: season.slug, userId: { in: users.map((u) => u.id) } },
      _sum: { points: true },
      _count: true,
    });
    const rows = users
      .map((user) => {
        const own = sums.filter((s) => s.userId === user.id);
        return {
          user,
          points: own.reduce((sum, s) => sum + (s._sum.points ?? 0), 0),
          solved: own.find((s) => s.isCorrect)?._count ?? 0,
        };
      })
      .sort(
        (a, b) =>
          b.points - a.points ||
          b.solved - a.solved ||
          a.user.name.localeCompare(b.user.name, 'ar'),
      );
    return {
      // Players level on points share a place.
      rows: rows.map((r) => ({
        ...r,
        rank: 1 + rows.filter((o) => o.points > r.points).length,
      })),
    };
  }

  private async friendsAndMe(userId: string) {
    const rows = await this.prisma.friendship.findMany({
      where: {
        status: 'ACCEPTED',
        OR: [{ requesterId: userId }, { addresseeId: userId }],
      },
      select: { requesterId: true, addresseeId: true },
    });
    const ids = rows.map((r) =>
      r.requesterId === userId ? r.addresseeId : r.requesterId,
    );
    return this.prisma.user.findMany({
      where: { id: { in: [userId, ...ids] } },
      select: USER_SELECT,
    });
  }

  private async roomPlayers(userId: string, roomId: string) {
    const members = await this.prisma.roomMember.findMany({
      where: {
        roomId,
        keptAt: { not: null },
        room: { pinnedAt: { not: null } },
      },
      select: { user: { select: USER_SELECT } },
    });
    if (!members.some((m) => m.user.id === userId))
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    return members.map((m) => m.user);
  }

  /** Every season in the image with the first night that stands for it. */
  async seasons() {
    return Promise.all(
      riddleSeasons().map(async (file) => ({
        slug: file.slug,
        title: file.title,
        nights: file.nights.length,
        firstNight: await this.firstNightOf(file),
        expected: file.firstNight,
        answers: await this.prisma.riddleAnswer.count({
          where: { season: file.slug },
        }),
      })),
    );
  }

  /** Sets the first night once the moon has been seen. It cannot move after somebody answered. */
  async setFirstNight(adminId: string, slug: string, firstNight: string) {
    const file = riddleSeasons().find((s) => s.slug === slug);
    if (!file) throw new NotFoundException(coded('RIDDLES_OFF'));
    if (await this.prisma.riddleAnswer.count({ where: { season: slug } }))
      throw new ConflictException(coded('RIDDLES_STARTED'));
    const date = new Date(`${firstNight}T00:00:00Z`);
    await this.prisma.riddleSeason.upsert({
      where: { slug },
      update: { firstNight: date },
      create: { slug, firstNight: date },
    });
    await this.audit.log({
      userId: adminId,
      action: 'admin.riddles.first_night',
      resource: 'riddle_season',
      resourceId: slug,
      metadata: { firstNight },
    });
    return { slug, firstNight };
  }
}
