import {
  FeatureFlagController,
  VOICE_CALLS_FLAG,
} from './feature-flag.controller';

const row = (key: string, enabled: boolean, category = 'modules') => ({
  id: `id-${key}`,
  key,
  enabled,
  label: `Label ${key}`,
  description: 'not sent',
  category,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

describe('FeatureFlagController', () => {
  const make = (rows: ReturnType<typeof row>[], livekit: boolean) =>
    new FeatureFlagController(
      { getAll: jest.fn().mockResolvedValue(rows) } as never,
      { isConfigured: () => livekit } as never,
    );

  it('lists the stored flags with key, enabled, label and category only', async () => {
    const res = await make(
      [row('rooms', true), row('ai', false, 'ai')],
      true,
    ).getAll();
    expect(res.slice(0, 2)).toEqual([
      {
        key: 'rooms',
        enabled: true,
        label: 'Label rooms',
        category: 'modules',
      },
      { key: 'ai', enabled: false, label: 'Label ai', category: 'ai' },
    ]);
  });

  it.each([
    [true, true],
    [false, false],
  ])(
    'adds voice_calls, on only where LiveKit is configured (configured: %s)',
    async (livekit, enabled) => {
      const res = await make([row('rooms', true)], livekit).getAll();
      expect(res).toHaveLength(2);
      expect(res[1]).toEqual({
        key: VOICE_CALLS_FLAG,
        enabled,
        label: 'Voice and video calls (LiveKit configured)',
        category: 'modules',
      });
    },
  );

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
  ])(
    'a stored voice_calls row %s with LiveKit configured %s reads %s, once',
    async (stored, livekit, enabled) => {
      const res = await make(
        [row(VOICE_CALLS_FLAG, stored), row('rooms', true)],
        livekit,
      ).getAll();
      expect(res.filter((f) => f.key === VOICE_CALLS_FLAG)).toEqual([
        {
          key: VOICE_CALLS_FLAG,
          enabled,
          label: `Label ${VOICE_CALLS_FLAG}`,
          category: 'modules',
        },
      ]);
      expect(res).toHaveLength(2);
    },
  );
});
