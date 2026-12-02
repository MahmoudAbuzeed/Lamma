import { PrismaService } from '../../src/prisma/prisma.service';
import { QuizBankService } from '../../src/quiz/quiz-bank.service';
import type { BankQuiz } from '../../src/quiz/quiz-bank.service';
import { removeBank, seedBank, SeededBank } from '../kit/content';
import { makeUser } from '../kit/gamification';

const CONCURRENCY = 8;

describe('question bank rounds under concurrency (real Postgres)', () => {
  // Two clients with separate pools stand in for two horizontally scaled tasks.
  const a = new PrismaService();
  const b = new PrismaService();
  const services = [new QuizBankService(a), new QuizBankService(b)];
  let bank: SeededBank;
  let quiz: BankQuiz;

  beforeAll(async () => {
    await Promise.all([a.$connect(), b.$connect()]);
    bank = await seedBank(a, { items: 40, drawCount: 10 });
    quiz = { id: bank.id, difficulty: 'MEDIUM', drawCount: 10 };
  });
  afterAll(async () => {
    await removeBank(a, bank);
    await Promise.all([a.$disconnect(), b.$disconnect()]);
  });

  const row = (userId: string) =>
    a.quizBankProgress.findUniqueOrThrow({
      where: { userId_quizId: { userId, quizId: bank.id } },
    });

  it('deals one round when a first read lands many times at once', async () => {
    const user = await makeUser(a);
    const rounds = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        services[i % 2].openRound(user.id, quiz, bank.version, bank.doc),
      ),
    );
    const drawIds = new Set(rounds.map((r) => r.bank.drawId));
    expect(drawIds.size).toBe(1);
    for (const r of rounds) expect(r.itemIds).toEqual(rounds[0].itemIds);
    expect(rounds[0].itemIds).toHaveLength(10);
    const stored = await row(user.id);
    expect(stored.drawItemIds).toEqual(rounds[0].itemIds);
    expect(stored.rounds).toBe(0);
  });

  it('counts a round once when its play lands many times at once', async () => {
    const user = await makeUser(a);
    const round = await services[0].openRound(
      user.id,
      quiz,
      bank.version,
      bank.doc,
    );
    const match = await services[0].resolvePlay(
      user.id,
      quiz,
      bank.version,
      round.itemIds,
    );
    expect(match.kind).toBe('open');

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) => {
        const prisma = i % 2 ? b : a;
        return prisma.$transaction((tx) =>
          services[i % 2].closeRound(tx, user.id, bank.id, match),
        );
      }),
    );
    expect(results.filter((r) => r.closed)).toHaveLength(1);
    const stored = await row(user.id);
    expect(stored.rounds).toBe(1);
    expect(stored.drawId).toBeNull();
    expect(stored.prevItemIds).toEqual(round.itemIds);
    expect(stored.seen).toEqual(
      Object.fromEntries(round.itemIds.map((id) => [id, 1])),
    );
    // Every send that lost the race reads the state the winner left.
    for (const r of results) expect(r.seen).toEqual(stored.seen);
  });

  it('keeps players apart and removes the progress with the account', async () => {
    const [one, two] = await Promise.all([makeUser(a), makeUser(a)]);
    const [r1, r2] = await Promise.all([
      services[0].openRound(one.id, quiz, bank.version, bank.doc),
      services[1].openRound(two.id, quiz, bank.version, bank.doc),
    ]);
    expect(r1.bank.drawId).not.toBe(r2.bank.drawId);
    await a.user.delete({ where: { id: one.id } });
    await expect(
      a.quizBankProgress.count({ where: { userId: one.id } }),
    ).resolves.toBe(0);
    await expect(
      a.quizBankProgress.count({ where: { userId: two.id } }),
    ).resolves.toBe(1);
  });
});
