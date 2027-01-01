import { FEATURE_FLAGS } from '../../prisma/seed-feature-flags';
import { loadCatalog } from '../catalog/catalog';
import { repoRoot } from '../common/utils/repo-root';
import { OFFICIAL_MODES, UNLISTED_MODE_SLUGS } from '../mode/mode-rules';
import { GAMES, gameByKey, gameOf, gameTag, playsGame } from './games';

const pack = (over: object = {}) => ({
  tags: [gameTag('where-is-it'), 'catalog:game-where-is-it'],
  drawCount: 10,
  status: 'UNLISTED',
  ...over,
});

describe('GAMES', () => {
  it.each(GAMES.map((g) => [g.key, g] as const))(
    '%s has its own ruleset, on no list, and a flag of its own',
    (_key, g) => {
      const mode = OFFICIAL_MODES.find((m) => m.slug === g.modeSlug);
      expect(mode?.applicableFormats).toEqual([g.format]);
      expect(UNLISTED_MODE_SLUGS).toContain(g.modeSlug);
      expect(FEATURE_FLAGS.map((f) => f.key)).toContain(g.flag);
      expect(g.solo || g.room).toBe(true);
    },
  );

  // A picture that only the record knows loads nowhere until somebody uploads it by hand.
  it('ships every game with its pictures', () => {
    const packs = loadCatalog(repoRoot(__dirname)).filter((e) => e.file.game);
    expect(packs.length).toBeGreaterThan(0);
    for (const p of packs)
      expect([p.slug, p.media.filter((m) => !m.inRepo)]).toEqual([p.slug, []]);
  });

  it('has no two games on one key, flag or ruleset', () => {
    for (const k of ['key', 'flag', 'modeSlug'] as const)
      expect(new Set(GAMES.map((g) => g[k])).size).toBe(GAMES.length);
  });
});

describe('gameOf', () => {
  it('reads the game off its pack', () => {
    expect(gameOf(pack())).toBe(gameByKey('where-is-it'));
  });

  it.each([
    ['a quiz hidden by a moderator that carries the tag', { drawCount: null }],
    ['a listed bank', { status: 'LAB' }],
    ['a game this server does not know', { tags: ['game:chess'] }],
    ['a pack without the tag', { tags: ['topic'] }],
    ['a quiz with no tags', { tags: undefined }],
  ])('is null for %s', (_label, over) => {
    expect(gameOf(pack(over))).toBeNull();
  });
});

describe('playsGame', () => {
  it('keeps a game and its pack together', () => {
    const quiz = { tags: ['topic'], drawCount: 10, status: 'LAB' };
    expect(playsGame('where-is-it', pack())).toBe(true);
    expect(playsGame('classic', quiz)).toBe(true);
    expect(playsGame(null, quiz)).toBe(true);
    expect(playsGame('classic', pack())).toBe(false);
    expect(playsGame('hidden-picture', pack())).toBe(false);
    expect(playsGame('where-is-it', quiz)).toBe(false);
  });
});
