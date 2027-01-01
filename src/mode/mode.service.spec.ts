import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { makeFlags, makePrisma } from '../../test/kit/mocks';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { DEFAULT_RULES } from './mode-rules';
import { ModeService } from './mode.service';

function mode(over: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    slug: null,
    name: 'My mode',
    description: null,
    isOfficial: false,
    rules: { timer: { kind: 'perItem', seconds: 10 } },
    applicableFormats: ['CLASSIC'],
    status: 'DRAFT',
    plays: 0,
    authorId: 'u1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function setup(flags: Record<string, boolean> = {}) {
  const prisma = makePrisma();
  const f = makeFlags(flags);
  const service = new ModeService(
    prisma as any,
    f as any,
    new JsonSchemaService(),
  );
  return { service, prisma, flags: f };
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
  throw new Error('expected a rejection');
};

describe('ModeService', () => {
  describe('list', () => {
    // One of each kind to pick from: the twins stay playable by slug, off the list.
    const listed = [
      { slug: null },
      {
        slug: {
          notIn: [
            'minefield',
            'forced-order',
            'random-order',
            'live-5',
            'showdown',
            'teams',
            'where-is-it',
            'hidden-picture',
            'quick-eye',
            'spot-the-difference',
            'memory-pairs',
            'draw-and-guess',
          ],
        },
      },
    ];

    it('returns published modes, official first, filtered by format', async () => {
      const { service, prisma } = setup();
      prisma.mode.findMany.mockResolvedValue([]);
      await service.list('MAP', 'en');
      const args = prisma.mode.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        status: 'PUBLISHED',
        OR: listed,
        applicableFormats: { has: 'MAP' },
      });
      expect(args.orderBy[0]).toEqual({ isOfficial: 'desc' });
      expect(args.take).toBe(100);
    });

    it('has no format filter without a format', async () => {
      const { service, prisma } = setup();
      prisma.mode.findMany.mockResolvedValue([]);
      await service.list();
      expect(prisma.mode.findMany.mock.calls[0][0].where).toEqual({
        status: 'PUBLISHED',
        OR: listed,
      });
    });

    it('localizes official modes and leaves user modes as written', async () => {
      const { service, prisma } = setup();
      prisma.mode.findMany.mockResolvedValue([
        mode({ id: 'o', slug: 'classic', isOfficial: true, name: 'Classic' }),
        mode({ id: 'u', name: 'Mine' }),
      ]);
      const rows = await service.list(undefined, 'ar-EG');
      expect(rows[0].name).toBe('كلاسيك');
      expect(rows[1].name).toBe('Mine');
    });
  });

  it('lists Aflam only once its switch is on', async () => {
    const rows = [
      mode({ id: 'a', slug: 'aflam', isOfficial: true, status: 'PUBLISHED' }),
      mode({ id: 'c', slug: 'classic', isOfficial: true, status: 'PUBLISHED' }),
      mode({ id: 'u', status: 'PUBLISHED' }),
    ];
    for (const [flags, ids] of [
      [{}, ['c', 'u']],
      [{ aflam: false }, ['c', 'u']],
      [{ aflam: true }, ['a', 'c', 'u']],
    ] as const) {
      const { service, prisma } = setup(flags);
      prisma.mode.findMany.mockResolvedValue(rows);
      expect((await service.list()).map((m) => m.id)).toEqual(ids);
    }
  });

  it('lists the modes two teams answer together only once their switch is on', async () => {
    const captain = { team: { enabled: true, size: 2, answer: 'captain' } };
    const rows = [
      mode({
        id: 't',
        slug: 'teams',
        isOfficial: true,
        status: 'PUBLISHED',
        rules: captain,
      }),
      mode({ id: 'c', slug: 'classic', isOfficial: true, status: 'PUBLISHED' }),
      mode({ id: 'mine', status: 'PUBLISHED', rules: captain }),
      // Players who answer alone on teams were never behind the switch.
      mode({
        id: 'each',
        status: 'PUBLISHED',
        rules: { team: { enabled: true, size: 2 } },
      }),
    ];
    for (const [flags, ids] of [
      [{}, ['c', 'each']],
      [{ team_play: false }, ['c', 'each']],
      [{ team_play: true }, ['t', 'c', 'mine', 'each']],
    ] as const) {
      const { service, prisma } = setup(flags);
      prisma.mode.findMany.mockResolvedValue(rows);
      expect((await service.list()).map((m) => m.id)).toEqual(ids);
    }
  });

  it('mine lists the author modes that are not removed', async () => {
    const { service, prisma } = setup();
    prisma.mode.findMany.mockResolvedValue([mode()]);
    await service.mine('u1');
    expect(prisma.mode.findMany.mock.calls[0][0].where).toEqual({
      authorId: 'u1',
      status: { not: 'REMOVED' },
    });
  });

  describe('get / getBySlugOrId', () => {
    it('get hides missing and removed modes', async () => {
      const { service, prisma } = setup();
      prisma.mode.findUnique.mockResolvedValueOnce(null);
      expect(await code(service.get('x'))).toBe('MODE_NOT_FOUND');
      prisma.mode.findUnique.mockResolvedValueOnce(mode({ status: 'REMOVED' }));
      await expect(service.get('m1')).rejects.toBeInstanceOf(NotFoundException);
      prisma.mode.findUnique.mockResolvedValueOnce(mode());
      expect((await service.get('m1')).id).toBe('m1');
    });

    it('getBySlugOrId matches id or slug among published modes', async () => {
      const { service, prisma } = setup();
      prisma.mode.findFirst.mockResolvedValueOnce(
        mode({ slug: 'classic', isOfficial: true, status: 'PUBLISHED' }),
      );
      const m = await service.getBySlugOrId('classic', 'en');
      expect(m.name).toBe('Classic');
      expect(prisma.mode.findFirst.mock.calls[0][0].where).toEqual({
        OR: [{ id: 'classic' }, { slug: 'classic' }],
        status: 'PUBLISHED',
      });
      prisma.mode.findFirst.mockResolvedValueOnce(null);
      expect(await code(service.getBySlugOrId('nope'))).toBe('MODE_NOT_FOUND');
    });
  });

  describe('buildRules', () => {
    it('merges over the defaults', () => {
      const { service } = setup();
      const rules = service.buildRules({ suddenDeath: true }, ['CLASSIC']);
      expect(rules.suddenDeath).toBe(true);
      expect(rules.timer).toEqual(DEFAULT_RULES.timer);
    });

    it('reports schema errors as INVALID_MODE', () => {
      const { service } = setup();
      try {
        service.buildRules({ timer: { kind: 'quiz', seconds: 1 } }, [
          'CLASSIC',
        ]);
        throw new Error('expected a throw');
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        const body = (e as BadRequestException).getResponse() as any;
        expect(body.code).toBe('INVALID_MODE');
        expect(body.errors.join()).toMatch(/timer\/seconds/);
      }
    });

    it('reports combination errors as INVALID_MODE', () => {
      const { service } = setup();
      try {
        service.buildRules({ bingo: { enabled: true, size: 3 } }, ['CLASSIC']);
        throw new Error('expected a throw');
      } catch (e) {
        const body = (e as BadRequestException).getResponse() as any;
        expect(body.code).toBe('INVALID_MODE');
        expect(body.errors).toContain(
          'bingo applies to CLICKABLE quizzes only',
        );
      }
    });

    it.each([
      ['a cover over the picture', { pictureCover: 'tiles' }],
      ['a reach for the pin', { tolerance: { mapReachKm: 3000 } }],
    ])('keeps %s for the games', (_label, rules) => {
      const { service } = setup();
      try {
        service.buildRules(rules, ['MULTIPLE_CHOICE'] as never);
        throw new Error('expected a rejection');
      } catch (e) {
        const res = (e as BadRequestException).getResponse() as {
          code: string;
          errors: string[];
        };
        expect(res.code).toBe('INVALID_MODE');
        expect(res.errors).toEqual([
          'pictureCover and mapReachKm are for official modes only',
        ]);
      }
    });

    it('never lets a creator turn Aflam on', () => {
      const { service } = setup();
      try {
        service.buildRules({ aflam: { enabled: true } }, ['CLASSIC'] as never);
        throw new Error('expected a rejection');
      } catch (e) {
        const res = (e as BadRequestException).getResponse() as {
          code: string;
          errors: string[];
        };
        expect(res.code).toBe('INVALID_MODE');
        expect(res.errors).toContain('aflam is an official mode only');
      }
    });

    it('lets a creator build a captain-answer team mode only while team play is on', () => {
      const rules = {
        timer: { kind: 'perItem', seconds: 20 },
        team: { enabled: true, size: 2, answer: 'captain' },
      };
      const on = setup({ team_play: true });
      expect(on.service.buildRules(rules, ['CLASSIC'] as never).team).toEqual({
        enabled: true,
        size: 2,
        answer: 'captain',
      });
      for (const flags of [{}, { team_play: false }]) {
        const { service } = setup(flags);
        try {
          service.buildRules(rules, ['CLASSIC'] as never);
          throw new Error('expected a rejection');
        } catch (e) {
          const res = (e as BadRequestException).getResponse() as {
            code: string;
            errors: string[];
          };
          expect(res.code).toBe('INVALID_MODE');
          expect(res.errors).toEqual([
            'captain-answer team modes are not available',
          ]);
        }
      }
      // An unknown way to answer is refused by the schema.
      expect(() =>
        on.service.buildRules(
          { ...rules, team: { enabled: true, size: 2, answer: 'vote' } },
          ['CLASSIC'] as never,
        ),
      ).toThrow(BadRequestException);
    });

    it('rulesOf fills in the defaults', () => {
      const { service } = setup();
      expect(service.rulesOf({ rules: {} })).toEqual(DEFAULT_RULES);
    });
  });

  describe('create', () => {
    const dto = {
      name: 'Speed',
      rules: { timer: { kind: 'perItem', seconds: 8 } },
      applicableFormats: ['CLASSIC' as const],
    };

    it('refuses when the mode builder is off', async () => {
      const { service, prisma } = setup({ mode_builder: false });
      await expect(service.create('u1', dto)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(await code(service.create('u1', dto))).toBe('MODE_BUILDER_OFF');
      expect(prisma.mode.create).not.toHaveBeenCalled();
    });

    it('stores a DRAFT user mode with merged rules', async () => {
      const { service, prisma } = setup();
      await service.create('u1', dto);
      const data = prisma.mode.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        authorId: 'u1',
        name: 'Speed',
        isOfficial: false,
        status: 'DRAFT',
        applicableFormats: ['CLASSIC'],
      });
      expect(data.rules.timer).toEqual({ kind: 'perItem', seconds: 8 });
      expect(data.rules.version).toBe(1);
    });

    it('publishes right away when asked', async () => {
      const { service, prisma } = setup();
      await service.create('u1', { ...dto, publish: true });
      expect(prisma.mode.create.mock.calls[0][0].data.status).toBe('PUBLISHED');
    });

    it('rejects invalid rules before writing', async () => {
      const { service, prisma } = setup();
      await expect(
        service.create('u1', {
          ...dto,
          rules: { wager: { enabled: true, min: 0, max: 10 } },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.mode.create).not.toHaveBeenCalled();
    });
  });

  describe('ownership', () => {
    it.each([
      ['missing', null, 'MODE_NOT_FOUND'],
      ['removed', mode({ status: 'REMOVED' }), 'MODE_NOT_FOUND'],
      ['official', mode({ isOfficial: true }), 'NOT_MODE_AUTHOR'],
      ['someone else', mode({ authorId: 'u2' }), 'NOT_MODE_AUTHOR'],
    ])('update/publish/remove refuse a %s mode', async (_l, row, expected) => {
      const { service, prisma } = setup();
      prisma.mode.findUnique.mockResolvedValue(row);
      expect(await code(service.update('u1', 'm1', {}))).toBe(expected);
      expect(await code(service.publish('u1', 'm1'))).toBe(expected);
      expect(await code(service.remove('u1', 'm1'))).toBe(expected);
      expect(prisma.mode.update).not.toHaveBeenCalled();
    });
  });

  it('update/publish/remove refuse while the mode builder is off', async () => {
    const { service, prisma } = setup({ mode_builder: false });
    prisma.mode.findUnique.mockResolvedValue(mode());
    expect(await code(service.update('u1', 'm1', { name: 'New' }))).toBe(
      'MODE_BUILDER_OFF',
    );
    expect(await code(service.publish('u1', 'm1'))).toBe('MODE_BUILDER_OFF');
    expect(await code(service.remove('u1', 'm1'))).toBe('MODE_BUILDER_OFF');
    expect(prisma.mode.update).not.toHaveBeenCalled();
  });

  describe('update', () => {
    it('revalidates the stored rules against new formats', async () => {
      const { service, prisma } = setup();
      prisma.mode.findUnique.mockResolvedValue(
        mode({ rules: { bingo: { enabled: true, size: 3 } } }),
      );
      expect(
        await code(
          service.update('u1', 'm1', { applicableFormats: ['CLASSIC'] }),
        ),
      ).toBe('INVALID_MODE');
    });

    it('keeps the old formats and applies name, description and rules', async () => {
      const { service, prisma } = setup();
      prisma.mode.findUnique.mockResolvedValue(
        mode({ applicableFormats: ['MAP'] }),
      );
      await service.update('u1', 'm1', {
        name: 'New',
        description: '',
        rules: { suddenDeath: true },
      });
      const data = prisma.mode.update.mock.calls[0][0].data;
      expect(data.name).toBe('New');
      expect(data.description).toBe('');
      expect(data.applicableFormats).toEqual(['MAP']);
      expect(data.rules.suddenDeath).toBe(true);
    });

    it('leaves the name alone when none is given', async () => {
      const { service, prisma } = setup();
      prisma.mode.findUnique.mockResolvedValue(mode());
      await service.update('u1', 'm1', {});
      const data = prisma.mode.update.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('name');
      expect(data).not.toHaveProperty('description');
      expect(data.rules.timer).toEqual({ kind: 'perItem', seconds: 10 });
    });
  });

  it('publish and remove change the status', async () => {
    const { service, prisma } = setup();
    prisma.mode.findUnique.mockResolvedValue(mode());
    await service.publish('u1', 'm1');
    expect(prisma.mode.update.mock.calls[0][0].data).toEqual({
      status: 'PUBLISHED',
    });
    expect(await service.remove('u1', 'm1')).toEqual({ removed: true });
    expect(prisma.mode.update.mock.calls[1][0].data).toEqual({
      status: 'REMOVED',
    });
  });
});
