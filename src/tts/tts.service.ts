import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AZURE_LOCALE, defaultVoice, voiceById } from './voices';

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Azure neural text-to-speech (the host voice and host-read prompts). */
@Injectable()
export class TtsService {
  private readonly logger = new Logger(TtsService.name);
  private readonly key: string;
  private readonly region: string;

  constructor(config: ConfigService) {
    this.key = config.get<string>('AZURE_SPEECH_KEY') || '';
    this.region = config.get<string>('AZURE_SPEECH_REGION') || '';
    if (!this.key)
      this.logger.warn('AZURE_SPEECH_KEY not set: TTS and STT are disabled');
  }

  isConfigured(): boolean {
    return !!this.key && !!this.region;
  }

  /** mp3 at 24 kHz / 48 kbps. `style` is an Azure express-as style (cheerful, excited, …). */
  async synthesize(
    text: string,
    locale: string,
    voiceId?: string,
    style?: string,
    rate = '0%',
  ): Promise<Buffer> {
    if (!this.isConfigured())
      throw new ServiceUnavailableException({
        message: 'Speech is not configured',
        code: 'SPEECH_UNAVAILABLE',
      });
    const voice = (voiceId && voiceById(voiceId)) || defaultVoice(locale);
    const xmlLang = AZURE_LOCALE[voice.locale] ?? 'ar-EG';
    const inner = style
      ? `<mstts:express-as style="${escapeXml(style)}"><prosody rate="${rate}">${escapeXml(text)}</prosody></mstts:express-as>`
      : `<prosody rate="${rate}">${escapeXml(text)}</prosody>`;
    const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${xmlLang}"><voice name="${voice.id}">${inner}</voice></speak>`;
    const res = await fetch(
      `https://${this.region}.tts.speech.microsoft.com/cognitiveservices/v1`,
      {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': this.key,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          'User-Agent': 'lamma-backend',
        },
        body: ssml,
      },
    );
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      this.logger.error(`Azure TTS ${res.status}: ${body.slice(0, 200)}`);
      throw new ServiceUnavailableException({
        message: 'Speech synthesis failed',
        code: 'SPEECH_UNAVAILABLE',
      });
    }
    return Buffer.from(await res.arrayBuffer());
  }
}
