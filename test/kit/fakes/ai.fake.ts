import { AiUnavailableException } from '../../../src/common/exceptions/ai-unavailable.exception';
import { extractJsonObject } from '../../../src/common/parsers/extract-json-object';
import type { AiUsage, GenerateOptions } from '../../../src/ai/ai.service';

export type AiResponder = (opts: GenerateOptions) => string | object;

const USAGE: AiUsage = {
  model: 'fake-model',
  inputTokens: 10,
  outputTokens: 10,
  cacheRead: 0,
  cacheWrite: 0,
};

/**
 * Stands in for AiService. Off by default, matching a server with no
 * ANTHROPIC_API_KEY (every AI route answers 503). A suite turns it on with
 * `respondWith`, returning text or an object that is serialised as JSON.
 */
export class FakeAiService {
  private responder: AiResponder | null = null;
  readonly calls: GenerateOptions[] = [];

  respondWith(fn: AiResponder | null) {
    this.responder = fn;
  }

  isAvailable(): boolean {
    return this.responder !== null;
  }

  generateText(
    opts: GenerateOptions,
  ): Promise<{ text: string; usage: AiUsage }> {
    if (!this.responder) return Promise.reject(new AiUnavailableException());
    this.calls.push(opts);
    const out = this.responder(opts);
    const text = typeof out === 'string' ? out : JSON.stringify(out);
    return Promise.resolve({ text, usage: { ...USAGE } });
  }

  async generateJson<T>(
    opts: GenerateOptions,
  ): Promise<{ data: T; usage: AiUsage }> {
    const { text, usage } = await this.generateText(opts);
    const { parsed } = extractJsonObject(text);
    if (!parsed)
      throw new AiUnavailableException('The AI reply could not be parsed');
    return { data: parsed as unknown as T, usage };
  }

  recentUsage(): AiUsage[] {
    return [];
  }
}
