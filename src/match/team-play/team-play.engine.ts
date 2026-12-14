import { BadRequestException, NotFoundException } from '@nestjs/common';
import type Redis from 'ioredis';
import { coded, t, type Locale } from '../../i18n';
import { isTeamPlay, type ModeRules } from '../../mode/mode-rules';
import {
  checkAnswer,
  itemDifficulty,
  type AnswerPayload,
  type Item,
  type QuizDocument,
} from '../../quiz/quiz-document';
import type { RoomService } from '../../room/room.service';
import { scoreItem } from '../../scoring/scoring';
import { assignTeams, smallerTeam } from '../aflam/aflam-turns';
import type { MatchState } from '../match-state';
import type { MatchContext, PlayerState, Standing } from '../match.types';
import { TeamPlayState } from './team-play-state';
import {
  TEAM_SIDES,
  bySeat,
  captainOf,
  isTeamSide,
  nextCaptain,
  pickTeamAnswer,
  sidesCanPlay,
  teamAwards,
  teamStandings,
  teamTable,
  winnerOf,
  type TeamItemRecord,
} from './team-play';
import type {
  Suggestion,
  TeamAnswer,
  TeamAward,
  TeamRow,
  TeamSide,
  TeamState,
} from './team-play.types';

/** What the engine that owns the match lends to the team rules. */
export interface TeamPlayDeps {
  redis: Redis;
  state: MatchState;
  rooms: RoomService;
  emit: (
    ctx: MatchContext,
    event: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
  emitTo: (
    ctx: MatchContext,
    userIds: string[],
    event: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
  /** Closes the question (QUESTION → LOCKED) when `expectedSeq` is still current. */
  lock: (ctx: MatchContext, expectedSeq: number) => Promise<void>;
  itemTimeMs: (rules: ModeRules, itemCount: number) => number;
  itemAt: (ctx: MatchContext, idx: number) => Item;
  docAt: (ctx: MatchContext, idx: number) => QuizDocument;
}

/** The two sides a match starts with. */
export interface TeamSeats {
  order: string[];
  teams: Record<string, TeamSide>;
  sides: Array<{
    team: TeamSide;
    name: string | null;
    captainId: string | null;
  }>;
}

export interface SuggestDto {
  itemIdx: number;
  seq: number;
  /** `null` takes the caller's proposal back. */
  payload: AnswerPayload | null;
}

export type SuggestStatus =
  'accepted' | 'wrong_phase' | 'not_player' | 'locked' | 'team_locked';

export interface TeamAnswerDto {
  itemIdx: number;
  answerId: string;
  payload: AnswerPayload;
}

export type TeamAnswerStatus =
  'accepted' | 'dup' | 'not_captain' | 'not_player';

/** A side's answer as `match:reveal` shows it. */
export interface TeamRevealRow {
  team: TeamSide;
  byUserId: string | null;
  auto: boolean;
  payload: unknown;
  isCorrect: boolean;
  ms: number;
  points: number;
  streak: number;
}

/** A member's proposal as `match:reveal` shows it; it never scores by itself. */
export interface MemberRevealRow {
  userId: string;
  payload: unknown;
  isCorrect: boolean;
  ms: number;
  points: 0;
  streak: 0;
}

/**
 * A quiz match two teams answer together (`rules.team.answer === 'captain'`).
 * `MatchEngine` owns the match and its phases and calls in here for what a
 * team does instead of a player: proposals only teammates see, the captain's
 * one answer per question, the answer the server takes when nobody locked,
 * and the team table. A proposal and a locked answer go to the room only at
 * the reveal; before it they are sent with `emitTo` to the side that made them.
 */
export class TeamPlayEngine {
  private readonly store: TeamPlayState;

  constructor(private readonly d: TeamPlayDeps) {
    this.store = new TeamPlayState(d.redis);
  }

  // ─── Start ────────────────────────────────────────────────────────

  /**
   * Seats every player: a side chosen in the lobby is kept, the others fill
   * the smaller one, the players who are here first. Each side needs somebody
   * connected to answer for it.
   */
  async seats(
    roomId: string,
    order: string[],
    connected: ReadonlySet<string>,
  ): Promise<TeamSeats> {
    const { rooms } = this.d;
    const teams = assignTeams(
      [
        ...order.filter((id) => connected.has(id)),
        ...order.filter((id) => !connected.has(id)),
      ],
      await rooms.teamsOf(roomId),
    );
    const present = Object.fromEntries(
      Object.entries(teams).filter(([userId]) => connected.has(userId)),
    );
    if (!sidesCanPlay(present))
      throw new BadRequestException(coded('TEAM_EMPTY'));
    const stored = await rooms.storedTeamInfo(roomId);
    return {
      order,
      teams,
      sides: TEAM_SIDES.map((team) => ({
        team,
        name: stored.names[team] ?? null,
        captainId: captainOf(
          order,
          teams,
          team,
          stored.captains[team],
          connected,
        ),
      })),
    };
  }

  /** Writes the sides of a match that was just created; the lobby keeps them for the next one. */
  async begin(matchId: string, roomId: string, seats: TeamSeats) {
    await this.store.init(matchId, { order: seats.order, teams: seats.sides });
    await this.d.rooms.saveTeams(roomId, seats.teams);
  }

  // ─── The table ────────────────────────────────────────────────────

  async table(
    matchId: string,
    players: PlayerState[],
  ): Promise<{ standings: Standing[]; teams: TeamRow[] }> {
    const [states, order] = await Promise.all([
      this.store.teams(matchId),
      this.store.order(matchId),
    ]);
    // The players come out of a hash: a side lists its members as they sat down.
    const seated = bySeat(order, players);
    const teams = teamTable(states, seated);
    return { standings: teamStandings(seated, teams), teams };
  }

  /** The table as it is before anybody scored, for `match:started`. */
  openingTable(
    seats: TeamSeats,
    players: PlayerState[],
  ): { standings: Standing[]; teams: TeamRow[] } {
    const states: TeamState[] = seats.sides.map((s) => ({
      ...s,
      score: 0,
      streak: 0,
      bestStreak: 0,
      correct: 0,
      answered: 0,
      ms: 0,
    }));
    const teams = teamTable(states, players);
    return { standings: teamStandings(players, teams), teams };
  }

  private async sendTable(ctx: MatchContext, players?: PlayerState[]) {
    const all = players ?? (await this.d.state.players(ctx.meta.id));
    const { teams } = await this.table(ctx.meta.id, all);
    await this.d.emit(ctx, 'match:teams', { teams });
  }

  private members(players: PlayerState[], team: TeamSide): string[] {
    return players
      .filter((p) => p.role === 'PLAYER' && p.team === team && !p.isBot)
      .map((p) => p.userId);
  }

  /** The sides that still have somebody who may answer this question. */
  private open(players: PlayerState[]): TeamSide[] {
    return TEAM_SIDES.filter((team) =>
      players.some(
        (p) =>
          p.role === 'PLAYER' &&
          p.team === team &&
          p.connected &&
          !p.lockedOut &&
          !p.eliminated,
      ),
    );
  }

  /** The name the host says: the one the team chose, else its colour's. */
  nameOf(team: Pick<TeamRow, 'name' | 'color'>, lang: Locale): string {
    return team.name ?? t(lang, `host.team.${team.color}`);
  }

  // ─── Proposals ────────────────────────────────────────────────────

  /** A member proposes an answer; only the teammates hear of it. */
  async suggest(
    matchId: string,
    userId: string,
    dto: SuggestDto,
    rttMs = 0,
  ): Promise<{ status: SuggestStatus }> {
    const { state, redis } = this.d;
    const ctx = await state.context(matchId);
    if (!ctx) throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    const m = ctx.meta;
    if (!isTeamPlay(ctx.rules)) return { status: 'wrong_phase' };
    const qSeq = Number(await redis.hget(state.key(matchId), 'qSeq'));
    const qStart = Number(await redis.hget(state.key(matchId), 'qStart'));
    if (m.phase !== 'QUESTION' || dto.itemIdx !== m.itemIdx || dto.seq !== qSeq)
      return { status: 'wrong_phase' };
    const player = await state.player(matchId, userId);
    if (!player || player.role !== 'PLAYER' || !isTeamSide(player.team))
      return { status: 'not_player' };
    if (player.lockedOut) return { status: 'locked' };
    const team = player.team;
    if ((await this.store.answers(matchId, m.itemIdx))[team])
      return { status: 'team_locked' };
    if (dto.payload === null)
      await this.store.dropSuggestion(matchId, m.itemIdx, userId);
    else
      await this.store.suggest(matchId, m.itemIdx, userId, {
        payload: dto.payload,
        ms: Math.max(0, Date.now() - qStart - Math.min(rttMs / 2, 150)),
      });
    const players = await state.players(matchId);
    await this.d.emitTo(
      ctx,
      this.members(players, team).filter((id) => id !== userId),
      'match:team_suggestion',
      { itemIdx: m.itemIdx, team, userId, payload: dto.payload },
    );
    return { status: 'accepted' };
  }

  // ─── The team's answer ────────────────────────────────────────────

  private score(
    ctx: MatchContext,
    idx: number,
    payload: unknown,
    latencyMs: number,
    streak: number,
  ) {
    const item = this.d.itemAt(ctx, idx);
    const check = checkAnswer(
      this.d.docAt(ctx, idx),
      item,
      payload as AnswerPayload,
      ctx.rules.tolerance,
    );
    const scored = scoreItem(
      {
        isCorrect: check.isCorrect,
        closeness: check.closeness,
        latencyMs,
        timeLimitMs: this.d.itemTimeMs(ctx.rules, ctx.meta.itemCount),
        difficulty: itemDifficulty(item, 'MEDIUM'),
        streak,
        wager: 0,
        finale: false,
      },
      ctx.rules,
    );
    return { check, scored };
  }

  /**
   * The captain locks the team's answer: the first one stored is final. The
   * caller has already checked the phase, the item and the clock.
   */
  async answer(
    ctx: MatchContext,
    player: PlayerState,
    dto: TeamAnswerDto,
    serverMs: number,
  ): Promise<{ status: TeamAnswerStatus; serverMs?: number }> {
    const m = ctx.meta;
    if (!isTeamSide(player.team)) return { status: 'not_player' };
    const team = player.team;
    const existing = (await this.store.answers(m.id, m.itemIdx))[team];
    // A retry of the answer that was stored, whoever holds the armband now.
    if (existing?.answerId === dto.answerId)
      return { status: 'dup', serverMs: existing.serverMs };
    if ((await this.store.captainOf(m.id, team)) !== player.userId)
      return { status: 'not_captain' };
    if (existing) return { status: 'dup', serverMs: existing.serverMs };
    const mine = (await this.store.teams(m.id)).find((s) => s.team === team);
    const { check, scored } = this.score(
      ctx,
      m.itemIdx,
      dto.payload,
      serverMs,
      mine?.streak ?? 0,
    );
    const stored: TeamAnswer = {
      answerId: dto.answerId,
      payload: dto.payload,
      serverMs,
      isCorrect: check.isCorrect,
      closeness: check.closeness,
      points: scored.points,
      streakAfter: scored.streakAfter,
      by: player.userId,
      auto: false,
    };
    const put = await this.store.putAnswer(m.id, m.itemIdx, team, stored);
    if (!put.stored) return { status: 'dup', serverMs: put.existing.serverMs };
    await this.store.applyAnswer(m.id, team, {
      points: stored.points,
      streakAfter: stored.streakAfter,
      isCorrect: stored.isCorrect,
      ms: serverMs,
    });
    // What the captain sent is also what the captain proposed.
    await this.store.suggest(m.id, m.itemIdx, player.userId, {
      payload: dto.payload,
      ms: serverMs,
    });
    const players = await this.d.state.players(m.id);
    await this.d.emit(ctx, 'match:team_locked', {
      itemIdx: m.itemIdx,
      team,
      byUserId: player.userId,
    });
    await this.d.emitTo(
      ctx,
      this.members(players, team).filter((id) => id !== player.userId),
      'match:team_answer',
      {
        itemIdx: m.itemIdx,
        team,
        byUserId: player.userId,
        payload: dto.payload,
      },
    );
    await this.closeIfDone(ctx, players, true);
    return { status: 'accepted', serverMs };
  }

  /**
   * Tells the room how many sides have answered and closes the question when
   * no side is left that still may. `count` is off for a change that is not
   * an answer (a player who went away).
   */
  async closeIfDone(ctx: MatchContext, players?: PlayerState[], count = false) {
    const m = ctx.meta;
    const all = players ?? (await this.d.state.players(m.id));
    const answers = await this.store.answers(m.id, m.itemIdx);
    const waiting = this.open(all).filter((team) => !answers[team]);
    const answered = Object.keys(answers).length;
    if (count)
      await this.d.emit(ctx, 'match:answer_count', {
        itemIdx: m.itemIdx,
        answered,
        total: answered + waiting.length,
      });
    if (m.phase === 'QUESTION' && !waiting.length)
      await this.d.lock(ctx, m.phaseSeq);
  }

  // ─── Reveal ───────────────────────────────────────────────────────

  /**
   * Answers close for good: a side that never locked is held to what most of
   * its members proposed, at the slowest speed; a side with nothing loses its
   * streak. Safe to run again for the same item (a reveal replayed after a
   * pause): a stored answer is never replaced.
   */
  async settle(ctx: MatchContext, idx: number, players: PlayerState[]) {
    const m = ctx.meta;
    const [suggestions, answers, states] = await Promise.all([
      this.store.suggestions(m.id, idx),
      this.store.answers(m.id, idx),
      this.store.teams(m.id),
    ]);
    const itemTimeMs = this.d.itemTimeMs(ctx.rules, m.itemCount);
    for (const s of states) {
      if (answers[s.team]) continue;
      const members = this.members(players, s.team);
      const pick = pickTeamAnswer(
        Object.fromEntries(
          Object.entries(suggestions).filter(([id]) => members.includes(id)),
        ),
        s.captainId,
      );
      if (!pick) {
        if (s.streak) await this.store.resetStreak(m.id, s.team);
        continue;
      }
      const { check, scored } = this.score(
        ctx,
        idx,
        pick.payload,
        itemTimeMs,
        s.streak,
      );
      const stored: TeamAnswer = {
        answerId: `auto-${m.id}-${idx}-${s.team}`,
        payload: pick.payload,
        serverMs: itemTimeMs,
        isCorrect: check.isCorrect,
        closeness: check.closeness,
        points: scored.points,
        streakAfter: scored.streakAfter,
        by: pick.userId,
        auto: true,
      };
      const put = await this.store.putAnswer(m.id, idx, s.team, stored);
      if (put.stored)
        await this.store.applyAnswer(m.id, s.team, {
          points: stored.points,
          streakAfter: stored.streakAfter,
          isCorrect: stored.isCorrect,
          ms: itemTimeMs,
        });
    }
  }

  /** The rows of `match:reveal`; reads only, so a snapshot can rebuild them. */
  async revealRows(
    ctx: MatchContext,
    idx: number,
    players: PlayerState[],
  ): Promise<{
    perTeam: TeamRevealRow[];
    perPlayer: MemberRevealRow[];
    answers: Partial<Record<TeamSide, TeamAnswer>>;
  }> {
    const m = ctx.meta;
    const [suggestions, answers] = await Promise.all([
      this.store.suggestions(m.id, idx),
      this.store.answers(m.id, idx),
    ]);
    const perTeam = TEAM_SIDES.map((team): TeamRevealRow => {
      const a = answers[team];
      return a
        ? {
            team,
            byUserId: a.by,
            auto: a.auto,
            payload: a.payload,
            isCorrect: a.isCorrect,
            ms: a.serverMs,
            points: a.points,
            streak: a.streakAfter,
          }
        : {
            team,
            byUserId: null,
            auto: false,
            payload: null,
            isCorrect: false,
            ms: 0,
            points: 0,
            streak: 0,
          };
    });
    const perPlayer = players
      .filter((p) => p.role === 'PLAYER' && isTeamSide(p.team))
      .map((p): MemberRevealRow => {
        const s = suggestions[p.userId];
        return {
          userId: p.userId,
          payload: s?.payload ?? null,
          isCorrect: s ? this.isRight(ctx, idx, s) : false,
          ms: s?.ms ?? 0,
          points: 0,
          streak: 0,
        };
      });
    return { perTeam, perPlayer, answers };
  }

  private isRight(ctx: MatchContext, idx: number, s: Suggestion): boolean {
    return checkAnswer(
      this.d.docAt(ctx, idx),
      this.d.itemAt(ctx, idx),
      s.payload as AnswerPayload,
      ctx.rules.tolerance,
    ).isCorrect;
  }

  // ─── Podium ───────────────────────────────────────────────────────

  async winner(matchId: string): Promise<TeamSide | null> {
    return winnerOf(await this.store.teams(matchId));
  }

  async bestStreaks(matchId: string): Promise<Record<number, number>> {
    return Object.fromEntries(
      (await this.store.teams(matchId)).map((s) => [s.team, s.bestStreak]),
    );
  }

  /** Read from what each question left in Redis, so nothing is counted twice. */
  async awards(
    ctx: MatchContext,
    players: PlayerState[],
  ): Promise<TeamAward[]> {
    const m = ctx.meta;
    const items: TeamItemRecord[] = [];
    for (let idx = 0; idx < m.itemCount; idx++) {
      const [suggestions, answers] = await Promise.all([
        this.store.suggestions(m.id, idx),
        this.store.answers(m.id, idx),
      ]);
      items.push({
        suggestions: Object.entries(suggestions).map(([userId, s]) => ({
          userId,
          isCorrect: this.isRight(ctx, idx, s),
        })),
        answers: Object.fromEntries(
          Object.entries(answers).map(([team, a]) => [team, a.isCorrect]),
        ),
      });
    }
    return teamAwards(
      players.filter((p) => p.role === 'PLAYER'),
      items,
    );
  }

  /** The result as the recap's prompt reads it: the teams, not the players, scored. */
  async recapLines(
    matchId: string,
    players: Array<{ team: number | null; name: string }>,
    lang: Locale,
  ): Promise<string> {
    const { teams } = await this.table(matchId, []);
    const lines = [...teams]
      .sort((a, b) => a.rank - b.rank)
      .map((row) => {
        const names = players
          .filter((p) => p.team === row.team)
          .map((p) => p.name)
          .join(', ');
        return `${row.rank}. ${this.nameOf(row, lang)} (${names}): ${row.score} pts`;
      });
    return [
      'Two teams played, and each gave one answer per question; the players of a team share its result.',
      ...lines,
    ].join('\n');
  }

  // ─── Players coming and going ─────────────────────────────────────

  /**
   * The captain cannot lock any more (their socket dropped, they left the app
   * on this question, or they stopped playing): the armband goes to the next
   * teammate who can. With nobody to take it, it stays where it is.
   */
  async handover(ctx: MatchContext, userId: string): Promise<void> {
    const m = ctx.meta;
    const players = await this.d.state.players(m.id);
    const player = players.find((p) => p.userId === userId);
    if (!player || !isTeamSide(player.team)) return;
    if ((await this.store.captainOf(m.id, player.team)) !== userId) return;
    const next = nextCaptain(
      await this.store.order(m.id),
      players,
      player.team,
      userId,
    );
    if (!next) return;
    await this.store.setCaptain(m.id, player.team, next);
    await this.sendTable(ctx, players);
  }

  /**
   * A question is about to open. A side whose captain is away gets one who is
   * here, so a teammate who came back can lock. A question asked again after
   * a pause keeps the answers it had: the room and each side are told again.
   */
  async openItem(ctx: MatchContext, players: PlayerState[]) {
    const m = ctx.meta;
    const order = await this.store.order(m.id);
    let changed = false;
    for (const s of await this.store.teams(m.id)) {
      const captain = players.find((p) => p.userId === s.captainId);
      if (captain?.connected && captain.role === 'PLAYER') continue;
      const next = nextCaptain(order, players, s.team, s.captainId ?? '');
      if (!next) continue;
      await this.store.setCaptain(m.id, s.team, next);
      changed = true;
    }
    if (changed) await this.sendTable(ctx, players);
    const answers = await this.store.answers(m.id, m.itemIdx);
    for (const team of TEAM_SIDES) {
      const a = answers[team];
      if (!a) continue;
      await this.d.emit(ctx, 'match:team_locked', {
        itemIdx: m.itemIdx,
        team,
        byUserId: a.by,
      });
      await this.d.emitTo(
        ctx,
        this.members(players, team),
        'match:team_answer',
        {
          itemIdx: m.itemIdx,
          team,
          byUserId: a.by,
          payload: a.payload,
        },
      );
    }
  }

  /** A player who came in after the start joins the smaller side. */
  async seatNewcomer(ctx: MatchContext, userId: string): Promise<TeamSide> {
    const m = ctx.meta;
    const players = await this.d.state.players(m.id);
    const sides: Record<string, TeamSide> = {};
    for (const p of players)
      if (p.role === 'PLAYER' && p.userId !== userId && isTeamSide(p.team))
        sides[p.userId] = p.team;
    const team = smallerTeam(sides);
    await this.store.seat(m.id, userId);
    await this.d.rooms.saveTeams(m.roomId, { [userId]: team });
    if (!(await this.store.captainOf(m.id, team)))
      await this.store.setCaptain(m.id, team, userId);
    return team;
  }

  /** After a newcomer's seat is stored: everyone gets the table with them in it. */
  async announce(ctx: MatchContext) {
    await this.sendTable(ctx);
  }

  /** A member left the app on this question: what they proposed no longer counts. */
  async forget(ctx: MatchContext, userId: string) {
    const m = ctx.meta;
    const players = await this.d.state.players(m.id);
    const player = players.find((p) => p.userId === userId);
    if (!player || !isTeamSide(player.team)) return;
    await this.store.dropSuggestion(m.id, m.itemIdx, userId);
    await this.d.emitTo(
      ctx,
      this.members(players, player.team).filter((id) => id !== userId),
      'match:team_suggestion',
      { itemIdx: m.itemIdx, team: player.team, userId, payload: null },
    );
  }

  /** True when the caller's side has given its answer to the current question. */
  async hasAnswered(ctx: MatchContext, player: PlayerState): Promise<boolean> {
    if (!isTeamSide(player.team)) return false;
    return !!(await this.store.answers(ctx.meta.id, ctx.meta.itemIdx))[
      player.team
    ];
  }

  // ─── Snapshot ─────────────────────────────────────────────────────

  /** What a client needs beside the usual snapshot to draw any team screen again. */
  async snapshot(
    ctx: MatchContext,
    players: PlayerState[],
    me: PlayerState | null | undefined,
    inItem: boolean,
  ) {
    const m = ctx.meta;
    const myTeam =
      me && me.role === 'PLAYER' && isTeamSide(me.team) ? me.team : null;
    const [suggestions, answers] = inItem
      ? await Promise.all([
          this.store.suggestions(m.id, m.itemIdx),
          this.store.answers(m.id, m.itemIdx),
        ])
      : [{} as Record<string, Suggestion>, {}];
    const mine = myTeam === null ? undefined : answers[myTeam];
    const mates = myTeam === null ? [] : this.members(players, myTeam);
    const shown = m.phase === 'REVEAL';
    return {
      myTeam,
      teamsLocked: TEAM_SIDES.filter((team) => !!answers[team]),
      answered: Object.keys(answers).length,
      teamSuggestions: Object.entries(suggestions)
        .filter(([userId]) => mates.includes(userId))
        .map(([userId, s]) => ({ userId, payload: s.payload })),
      teamAnswer: mine
        ? {
            byUserId: mine.by,
            auto: mine.auto,
            payload: mine.payload,
            serverMs: mine.serverMs,
            // The verdict is for the reveal, as it is for the room.
            ...(shown && { isCorrect: mine.isCorrect, points: mine.points }),
          }
        : null,
      teamReveal:
        shown && inItem
          ? await this.revealRows(ctx, m.itemIdx, players).then(
              ({ perTeam, perPlayer }) => ({ perTeam, perPlayer }),
            )
          : null,
    };
  }
}
