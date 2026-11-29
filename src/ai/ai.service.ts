import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { PrismaService } from '../prisma/prisma.service';
import { recordServerEvent } from '../analytics/server-events';
import { AiUnavailableException } from '../common/exceptions/ai-unavailable.exception';
import { extractJsonObject } from '../common/parsers/extract-json-object';

export type AiTier = 'standard' | 'light';

export interface AiImage {
  base64: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
}

export interface GenerateOptions {
  system: string;
  user: string;
  tier?: AiTier;
  maxTokens?: number;
  images?: AiImage[];
  /** Cache the system block for an hour (same prompt reused across users). */
  cacheSystem?: boolean;
  temperature?: number;
  /** What the call is for (`draft`, `pack_generate`, …): cost is reported per purpose. */
  purpose?: string;
  /** The player the call is made for, when there is one. */
  userId?: string;
}

export interface AiUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Thin wrapper over the Anthropic SDK: two tiers (standard for drafting and
 * review, light for host lines and recaps), optional vision, JSON extraction,
 * a circuit breaker for provider outages, and the `ai_enabled` kill switch.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly client: Anthropic | null;
  private readonly models: Record<AiTier, string>;
  private breakerOpenUntil = 0;
  private usageTotals: AiUsage[] = [];

  constructor(
    config: ConfigService,
    private readonly flags: FeatureFlagService,
    private readonly prisma: PrismaService,
  ) {
    const key = config.get<string>('ANTHROPIC_API_KEY') || '';
    this.client = key
      ? new Anthropic({ apiKey: key, maxRetries: 3, timeout: 120_000 })
      : null;
    this.models = {
      standard: config.get<string>('AI_MODEL_STANDARD', 'claude-sonnet-5-5'),
      light: config.get<string>('AI_MODEL_LIGHT', 'claude-haiku-5-5'),
    };
    if (!this.client)
      this.logger.warn('ANTHROPIC_API_KEY not set: AI features are disabled');
  }

  isAvailable(): boolean {
    return (
      !!this.client &&
      this.flags.isEnabled('ai_enabled') &&
      Date.now() >= this.breakerOpenUntil
    );
  }

  private assertAvailable() {
    if (!this.isAvailable()) throw new AiUnavailableException();
  }

  private trip(err: unknown): never {
    const status = (err as { status?: number }).status;
    if (
      status === 401 ||
      status === 403 ||
      status === 429 ||
      status === 529 ||
      (status ?? 500) >= 500
    ) {
      this.breakerOpenUntil = Date.now() + 60_000;
      this.logger.error(`AI provider error ${status}: breaker open for 60s`);
    }
    throw new AiUnavailableException();
  }

  async generateText(
    opts: GenerateOptions,
  ): Promise<{ text: string; usage: AiUsage }> {
    this.assertAvailable();
    const model = this.models[opts.tier ?? 'standard'];
    const content: Anthropic.MessageParam['content'] = [
      ...(opts.images ?? []).map((img) => ({
        type: 'image' as const,
        source: {
          type: 'base64' as const,
          media_type: img.mediaType,
          data: img.base64,
        },
      })),
      { type: 'text' as const, text: opts.user },
    ];
    try {
      const res = await this.client!.messages.create({
        model,
        max_tokens: opts.maxTokens ?? 4096,
        temperature: opts.temperature ?? 0.4,
        system:
          opts.cacheSystem === false
            ? opts.system
            : [
                {
                  type: 'text',
                  text: opts.system,
                  cache_control: { type: 'ephemeral' },
                },
              ],
        messages: [{ role: 'user', content }],
      });
      const text = res.content
        .map((c) => (c.type === 'text' ? c.text : ''))
        .join('');
      const usage: AiUsage = {
        model,
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
        cacheRead:
          (res.usage as { cache_read_input_tokens?: number })
            .cache_read_input_tokens ?? 0,
        cacheWrite:
          (res.usage as { cache_creation_input_tokens?: number })
            .cache_creation_input_tokens ?? 0,
      };
      this.usageTotals.push(usage);
      if (this.usageTotals.length > 1000)
        this.usageTotals = this.usageTotals.slice(-500);
      recordServerEvent(this.prisma, 'ai_call', opts.userId ?? null, {
        purpose: opts.purpose ?? 'other',
        ...usage,
      });
      return { text, usage };
    } catch (err) {
      this.trip(err);
    }
  }

  /** Generates and parses the first JSON object in the reply. */
  async generateJson<T>(
    opts: GenerateOptions,
  ): Promise<{ data: T; usage: AiUsage }> {
    const { text, usage } = await this.generateText(opts);
    const { parsed, error } = extractJsonObject(text);
    if (!parsed) {
      this.logger.warn(`AI JSON parse failed: ${error ?? 'empty'}`);
      throw new AiUnavailableException('The AI reply could not be parsed');
    }
    return { data: parsed as unknown as T, usage };
  }

  /** Recent usage for the admin cost view. */
  recentUsage(): AiUsage[] {
    return this.usageTotals.slice(-200);
  }
}
