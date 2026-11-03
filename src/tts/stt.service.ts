import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AZURE_LOCALE } from './voices';
import { toLocale } from '../i18n';

export interface SttCandidate {
  text: string;
  confidence: number;
}

/** Azure short-audio speech-to-text (≤ 60 s, used for voice answers and transcripts). */
@Injectable()
export class SttService {
  private readonly logger = new Logger(SttService.name);
  private readonly key: string;
  private readonly region: string;

  constructor(config: ConfigService) {
    this.key = config.get<string>('AZURE_SPEECH_KEY') || '';
    this.region = config.get<string>('AZURE_SPEECH_REGION') || '';
  }

  isConfigured(): boolean {
    return !!this.key && !!this.region;
  }

  /** `mime` is audio/wav (PCM 16 kHz mono) or audio/ogg;codecs=opus / audio/webm;codecs=opus. */
  async recognize(
    audio: Buffer,
    mime: string,
    locale: string,
  ): Promise<SttCandidate[]> {
    if (!this.isConfigured())
      throw new ServiceUnavailableException({
        message: 'Speech is not configured',
        code: 'SPEECH_UNAVAILABLE',
      });
    const lang = AZURE_LOCALE[toLocale(locale)];
    const url = `https://${this.region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${lang}&format=detailed&profanity=raw`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': this.key,
        'Content-Type': mime,
        Accept: 'application/json',
      },
      body: new Uint8Array(audio),
    });
    if (!res.ok) {
      this.logger.error(
        `Azure STT ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`,
      );
      throw new ServiceUnavailableException({
        message: 'Speech recognition failed',
        code: 'SPEECH_UNAVAILABLE',
      });
    }
    const data = (await res.json()) as {
      RecognitionStatus: string;
      NBest?: Array<{
        Display?: string;
        Lexical?: string;
        Confidence?: number;
      }>;
      DisplayText?: string;
    };
    if (data.RecognitionStatus !== 'Success') return [];
    const nbest = data.NBest ?? [];
    const out = nbest
      .map((n) => ({
        text: n.Display ?? n.Lexical ?? '',
        confidence: n.Confidence ?? 0,
      }))
      .filter((c) => c.text);
    if (!out.length && data.DisplayText)
      out.push({ text: data.DisplayText, confidence: 0.5 });
    return out.slice(0, 5);
  }
}
