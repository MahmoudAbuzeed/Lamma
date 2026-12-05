import { makePrisma, PrismaMock } from '../../test/kit/mocks';
import { MonetizationReportService } from './monetization-report.service';

/** One answer per query, in the order the service asks. */
const answers = (over: Partial<Record<number, unknown[]>> = {}) =>
  [
    [{ active: 12n, hosts: 2n }],
    [
      { country: 'EG', players: 9n, hosts: 1n },
      { country: 'unknown', players: 3n, hosts: 1n },
    ],
    [
      {
        matches: 4n,
        gatherings: 3n,
        p50: 1.5,
        p90: 1.9000000001,
        max: 2,
        regulars: 1n,
      },
    ],
    [{ p50: 3, p90: 8.200000000000001, max: 10, above: 1n, above_hosts: 1n }],
    [{ rooms: 4n, bigger: 2n, bigger_hosts: 2n, no_limit: 1n }],
    [{ calls: 4n, input: 158n, output: 54n }],
    [{ purpose: 'draft', calls: 2n, input: 150n, output: 50n }],
    [{ packs: 1n, users: 1n }],
    [{ packs: 4n, authors: 2n, p50: 2, p90: 2.8, max: 3 }],
    [
      { name: 'srv.ai_draft_quota', n: 3n, users: 2n, rooms: 0n, video: 0n },
      { name: 'srv.private_pack_cap', n: 1n, users: 1n, rooms: 0n, video: 0n },
      { name: 'srv.call_join', n: 3n, users: 3n, rooms: 2n, video: 1n },
      { name: 'srv.room_seats_full', n: 2n, users: 1n, rooms: 1n, video: 0n },
      {
        name: 'srv.streak_freeze_used',
        n: 1n,
        users: 1n,
        rooms: 0n,
        video: 0n,
      },
      { name: 'srv.streak_lost', n: 2n, users: 2n, rooms: 0n, video: 0n },
      { name: 'srv.phone_code_sent', n: 7n, users: 0n, rooms: 0n, video: 0n },
    ],
  ].map((rows, i) => over[i] ?? rows);

describe('MonetizationReportService', () => {
  let prisma: PrismaMock;
  let svc: MonetizationReportService;
  const queue = (rows: unknown[][]) => {
    prisma.$queryRaw.mockReset();
    for (const r of rows) prisma.$queryRaw.mockResolvedValueOnce(r);
  };

  beforeEach(() => {
    prisma = makePrisma();
    svc = new MonetizationReportService(prisma as never);
  });

  it('turns the rows into plain numbers, one section per question', async () => {
    queue(answers());
    expect(await svc.report(28)).toEqual({
      days: 28,
      players: {
        active: 12,
        hosts: 2,
        byCountry: [
          { country: 'EG', players: 9, hosts: 1 },
          { country: 'unknown', players: 3, hosts: 1 },
        ],
      },
      hosting: {
        matches: 4,
        gatherings: 3,
        gatheringsPerHost: { p50: 1.5, p90: 1.9, max: 2 },
        hostsOnTwoPlusWeeks: 1,
      },
      tables: {
        freeTable: 8,
        playersPerMatch: { p50: 3, p90: 8.2, max: 10 },
        matchesAboveFreeTable: 1,
        hostsAboveFreeTable: 1,
        rooms: 4,
        roomsAskingBigger: 2,
        hostsAskingBigger: 2,
        noLimitRooms: 1,
        seatsFull: { times: 2, rooms: 1 },
      },
      ai: {
        calls: 4,
        inputTokens: 158,
        outputTokens: 54,
        byPurpose: [
          { purpose: 'draft', calls: 2, inputTokens: 150, outputTokens: 50 },
        ],
        draftQuotaHits: 3,
        usersHittingDraftQuota: 2,
        packsDegradedByQuota: 1,
        usersWithDegradedPack: 1,
      },
      makers: {
        privatePacks: 4,
        authors: 2,
        packsPerAuthor: { p50: 2, p90: 2.8, max: 3 },
        capHits: 1,
      },
      calls: { joins: 3, rooms: 2, joinsWithCamera: 1 },
      signIn: { phoneCodesSent: 7 },
      streaks: {
        freezesUsed: 1,
        usersUsingFreeze: 1,
        streaksLost: 2,
        usersLosingStreak: 2,
      },
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(10);
  });

  it('is all zeros on an empty database, never undefined', async () => {
    queue(
      answers(
        Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, []])),
      ),
    );
    const r = await svc.report(7);
    expect(r.days).toBe(7);
    expect(r.players).toEqual({ active: 0, hosts: 0, byCountry: [] });
    expect(r.hosting.gatheringsPerHost).toEqual({ p50: 0, p90: 0, max: 0 });
    expect(r.ai).toMatchObject({ calls: 0, byPurpose: [], draftQuotaHits: 0 });
    expect(r.calls).toEqual({ joins: 0, rooms: 0, joinsWithCamera: 0 });
    expect(r.signIn).toEqual({ phoneCodesSent: 0 });
    expect(JSON.stringify(r)).not.toContain('null');
  });

  it('reads the window back from now', async () => {
    queue(answers());
    const before = Date.now();
    await svc.report(3);
    // The first value bound into the first query is the start of the window.
    const since = prisma.$queryRaw.mock.calls[0][1] as Date;
    expect(before - since.getTime()).toBeGreaterThanOrEqual(3 * 86_400_000 - 5);
    expect(before - since.getTime()).toBeLessThan(3 * 86_400_000 + 1000);
  });
});
