import Anthropic from '@anthropic-ai/sdk';
import { AiService } from './ai.service';
import { AiUnavailableException } from '../common/exceptions/ai-unavailable.exception';
import {
  makeConfig,
  makeFlags,
  makePrisma,
  PrismaMock,
} from '../../test/kit/mocks';

const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    messages: { create: (...args: unknown[]) => mockCreate(...args) },
  })),
}));

const reply = (text: string, usage: Record<string, number> = {}) => ({
  content: [
    { type: 'text', text },
    { type: 'tool_use', id: 't', name: 'x', input: {} },
  ],
  usage: { input_tokens: 10, output_tokens: 5, ...usage },
});

const opts = { system: 'sys', user: 'hello' };

describe('AiService', () => {
  let flags: ReturnType<typeof makeFlags>;
  let prisma: PrismaMock;
  let nowSpy: jest.SpyInstance<number, []>;
  let now: number;
  const make = (env: Record<string, unknown> = { ANTHROPIC_API_KEY: 'k' }) =>
    new AiService(makeConfig(env) as never, flags as never, prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    flags = makeFlags();
    prisma = makePrisma();
    now = 1_800_000_000_000;
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
    mockCreate.mockResolvedValue(reply('ok'));
  });
  afterEach(() => nowSpy.mockRestore());

  describe('availability', () => {
    it('is off without an API key and never builds a client', async () => {
      const ai = make({});
      expect(ai.isAvailable()).toBe(false);
      expect(Anthropic).not.toHaveBeenCalled();
      await expect(ai.generateText(opts)).rejects.toBeInstanceOf(
        AiUnavailableException,
      );
    });

    it('builds the client with retries and a timeout', () => {
      expect(make().isAvailable()).toBe(true);
      expect(Anthropic).toHaveBeenCalledWith({
        apiKey: 'k',
        maxRetries: 3,
        timeout: 120_000,
      });
    });

    it('honours the ai_enabled kill switch', async () => {
      const ai = make();
      flags.set('ai_enabled', false);
      expect(ai.isAvailable()).toBe(false);
      await expect(ai.generateText(opts)).rejects.toBeInstanceOf(
        AiUnavailableException,
      );
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });

  describe('generateText', () => {
    it('uses the standard tier, cached system and defaults', async () => {
      const res = await make().generateText(opts);
      expect(res.text).toBe('ok');
      expect(mockCreate).toHaveBeenCalledWith({
        model: 'claude-sonnet-5-5',
        max_tokens: 4096,
        temperature: 0.4,
        system: [
          { type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } },
        ],
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        ],
      });
    });

    it('uses the light tier and configured model names', async () => {
      await make({
        ANTHROPIC_API_KEY: 'k',
        AI_MODEL_LIGHT: 'light-model',
      }).generateText({
        ...opts,
        tier: 'light',
        maxTokens: 50,
        temperature: 0,
      });
      expect(mockCreate.mock.calls[0][0]).toMatchObject({
        model: 'light-model',
        max_tokens: 50,
        temperature: 0,
      });
    });

    it('sends a plain system string when caching is off', async () => {
      await make().generateText({ ...opts, cacheSystem: false });
      expect(mockCreate.mock.calls[0][0].system).toBe('sys');
    });

    it('puts images before the text block', async () => {
      await make().generateText({
        ...opts,
        images: [{ base64: 'AAA', mediaType: 'image/webp' }],
      });
      expect(mockCreate.mock.calls[0][0].messages[0].content).toEqual([
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/webp', data: 'AAA' },
        },
        { type: 'text', text: 'hello' },
      ]);
    });

    it('records usage including cache tokens', async () => {
      mockCreate.mockResolvedValue(
        reply('ok', {
          cache_read_input_tokens: 7,
          cache_creation_input_tokens: 3,
        }),
      );
      const ai = make();
      const { usage } = await ai.generateText(opts);
      expect(usage).toEqual({
        model: 'claude-sonnet-5-5',
        inputTokens: 10,
        outputTokens: 5,
        cacheRead: 7,
        cacheWrite: 3,
      });
      expect(ai.recentUsage()).toEqual([usage]);
    });

    it('records each call as a server event with its purpose and tokens', async () => {
      mockCreate.mockResolvedValueOnce(
        reply('ok', { cache_read_input_tokens: 7 }),
      );
      const ai = make();
      await ai.generateText({ ...opts, purpose: 'draft', userId: 'u1' });
      await ai.generateText(opts);
      const rows = prisma.clientEvent.create.mock.calls.map(
        (c: [{ data: Record<string, unknown> }]) => c[0].data,
      );
      expect(rows).toEqual([
        {
          userId: 'u1',
          name: 'srv.ai_call',
          props: {
            purpose: 'draft',
            model: 'claude-sonnet-5-5',
            inputTokens: 10,
            outputTokens: 5,
            cacheRead: 7,
            cacheWrite: 0,
          },
          ts: expect.any(Date),
        },
        expect.objectContaining({
          userId: null,
          props: expect.objectContaining({ purpose: 'other' }),
        }),
      ]);
    });

    it('a failed event write never fails the call', async () => {
      prisma.clientEvent.create.mockRejectedValue(new Error('db down'));
      await expect(make().generateText(opts)).resolves.toMatchObject({
        text: 'ok',
      });
    });

    it('keeps a bounded usage history', async () => {
      const ai = make();
      for (let i = 0; i < 1001; i++) await ai.generateText(opts);
      expect(ai.recentUsage()).toHaveLength(200);
      expect(
        (ai as unknown as { usageTotals: unknown[] }).usageTotals,
      ).toHaveLength(500);
    });
  });

  describe('circuit breaker', () => {
    it.each([401, 403, 429, 500, 529, 503, undefined])(
      'opens for 60 s on provider status %s',
      async (status) => {
        const ai = make();
        mockCreate.mockRejectedValueOnce(
          Object.assign(new Error('boom'), { status }),
        );
        await expect(ai.generateText(opts)).rejects.toBeInstanceOf(
          AiUnavailableException,
        );
        expect(ai.isAvailable()).toBe(false);
        await expect(ai.generateText(opts)).rejects.toBeInstanceOf(
          AiUnavailableException,
        );
        expect(mockCreate).toHaveBeenCalledTimes(1);

        now += 59_999;
        expect(ai.isAvailable()).toBe(false);
        now += 1;
        expect(ai.isAvailable()).toBe(true);
        await expect(ai.generateText(opts)).resolves.toMatchObject({
          text: 'ok',
        });
      },
    );

    it.each([400, 404, 413])(
      'stays closed on client error %s but still fails the call',
      async (status) => {
        const ai = make();
        mockCreate.mockRejectedValueOnce(
          Object.assign(new Error('bad'), { status }),
        );
        await expect(ai.generateText(opts)).rejects.toBeInstanceOf(
          AiUnavailableException,
        );
        expect(ai.isAvailable()).toBe(true);
      },
    );
  });

  describe('generateJson', () => {
    it('parses the first JSON object in the reply', async () => {
      mockCreate.mockResolvedValue(reply('Sure: {"a": 1, "b": [2]} done'));
      await expect(make().generateJson(opts)).resolves.toMatchObject({
        data: { a: 1, b: [2] },
      });
    });

    it('is unavailable with a detail when the reply has no JSON', async () => {
      mockCreate.mockResolvedValue(reply('no json here'));
      const err = (await make()
        .generateJson(opts)
        .catch((e: unknown) => e)) as AiUnavailableException;
      expect(err).toBeInstanceOf(AiUnavailableException);
      expect(err.getStatus()).toBe(503);
      expect(err.getResponse()).toMatchObject({
        code: 'AI_UNAVAILABLE',
        details: ['The AI reply could not be parsed'],
      });
    });
  });
});
