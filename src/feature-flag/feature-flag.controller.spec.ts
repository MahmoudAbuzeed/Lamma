import {
  AFLAM_FLAG,
  FeatureFlagController,
  VOICE_CALLS_FLAG,
} from './feature-flag.controller';
import { PHONE_AUTH_FLAG } from '../phone-code/phone-code.service';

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
  const make = (
    rows: ReturnType<typeof row>[],
    livekit: boolean,
    canSendCodes = false,
  ) =>
    new FeatureFlagController(
      { getAll: jest.fn().mockResolvedValue(rows) } as never,
      { isConfigured: () => livekit } as never,
      { canSend: () => canSendCodes } as never,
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
      expect(res).toHaveLength(5);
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
      expect(res).toHaveLength(5);
    },
  );

  // Every code is paid for, so unlike voice_calls a missing row is off.
  it.each([true, false])(
    'adds phone_auth as off when no row is stored (codes can be sent: %s)',
    async (canSend) => {
      const res = await make([row('rooms', true)], true, canSend).getAll();
      expect(res[2]).toEqual({
        key: PHONE_AUTH_FLAG,
        enabled: false,
        label: 'Phone sign-in (code sender configured)',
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
    'a stored phone_auth row %s where codes can be sent %s reads %s, once and in its place',
    async (stored, canSend, enabled) => {
      const res = await make(
        [row(PHONE_AUTH_FLAG, stored), row('rooms', true)],
        true,
        canSend,
      ).getAll();
      expect(res[0]).toEqual({
        key: PHONE_AUTH_FLAG,
        enabled,
        label: `Label ${PHONE_AUTH_FLAG}`,
        category: 'modules',
      });
      expect(res.filter((f) => f.key === PHONE_AUTH_FLAG)).toHaveLength(1);
      expect(res).toHaveLength(5);
    },
  );

  // Shipped ahead of the app's screens, and played on camera.
  it.each([
    [undefined, true, false],
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])(
    'aflam with a stored row %s and LiveKit configured %s reads %s',
    async (stored, livekit, enabled) => {
      const res = await make(
        [
          row('rooms', true),
          ...(stored === undefined ? [] : [row(AFLAM_FLAG, stored)]),
        ],
        livekit,
      ).getAll();
      const aflam = res.filter((f) => f.key === AFLAM_FLAG);
      expect(aflam).toHaveLength(1);
      expect(aflam[0]).toMatchObject({ enabled, category: 'modules' });
    },
  );

  it.each([
    [undefined, false],
    [true, true],
    [false, false],
  ])('room_lobby with a stored row %s reads %s', async (stored, enabled) => {
    const res = await make(
      stored === undefined ? [] : [row('room_lobby', stored)],
      true,
    ).getAll();
    const lobby = res.filter((f) => f.key === 'room_lobby');
    expect(lobby).toHaveLength(1);
    expect(lobby[0]).toMatchObject({ enabled, category: 'modules' });
  });
});
