import { Injectable } from '@nestjs/common';
import {
  DEFAULT_MATCH,
  MatchOptions,
  MatchResult,
  hashKey,
  keysFor,
  matchTyped,
  normalize,
} from './normalize';

export interface TypedMatchingSettings {
  fuzzy?: boolean;
  stripArticle?: boolean;
  unifyHamza?: boolean;
  foldTaaMarbuta?: boolean;
  foldAlefMaqsura?: boolean;
}

@Injectable()
export class AnswerMatchService {
  options(settings?: TypedMatchingSettings): MatchOptions {
    return { ...DEFAULT_MATCH, ...(settings ?? {}) };
  }

  normalize(text: string, settings?: TypedMatchingSettings): string {
    return normalize(text, this.options(settings));
  }

  match(
    input: string,
    spec: { canonical: string; aliases?: string[] },
    settings?: TypedMatchingSettings,
  ): MatchResult {
    return matchTyped(input, spec, this.options(settings));
  }

  hashedKeys(
    spec: { canonical: string; aliases?: string[] },
    salt: string,
    settings?: TypedMatchingSettings,
  ): string[] {
    return keysFor(spec, this.options(settings)).map((k) => hashKey(k, salt));
  }

  hash(key: string, salt: string): string {
    return hashKey(key, salt);
  }
}
