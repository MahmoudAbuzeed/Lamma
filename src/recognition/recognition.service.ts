import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AiService } from '../ai/ai.service';
import { SttService } from '../tts/stt.service';
import { AnswerMatchService } from '../answer-match/answer-match.service';
import {
  checkAnswer,
  QuizDocument,
  matchOptionsOf,
} from '../quiz/quiz-document';
import { DEFAULT_RULES } from '../mode/mode-rules';
import { HandwritingDto, VoiceDto } from './dto/recognition.dto';
import { coded, localeLabel, toLocale } from '../i18n';

export interface RecognitionResult {
  candidates: Array<{ text: string; confidence: number; normalized: string }>;
  matched: boolean | null;
  matchedText: string | null;
}

const HANDWRITING_SYSTEM = `You transcribe handwritten answers for a trivia game. The image shows one short handwritten answer (a name, a word, a number or a short phrase) in Arabic or English. Reply with JSON only: {"candidates":[{"text":"...","confidence":0.0-1.0}]} with up to 3 candidates ordered by confidence. Transcribe exactly what is written; do not translate or correct spelling. If nothing readable is present, return an empty candidates array.`;

@Injectable()
export class RecognitionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly stt: SttService,
    private readonly matcher: AnswerMatchService,
  ) {}

  async handwriting(
    userId: string,
    dto: HandwritingDto,
  ): Promise<RecognitionResult> {
    const { data } = await this.ai.generateJson<{
      candidates: Array<{ text: string; confidence: number }>;
    }>({
      system: HANDWRITING_SYSTEM,
      purpose: 'handwriting',
      userId,
      user: `Language hint: ${localeLabel(dto.lang)}. Transcribe the handwriting.`,
      tier: 'light',
      maxTokens: 300,
      images: [{ base64: dto.imageBase64, mediaType: dto.mime }],
      temperature: 0,
    });
    return this.finish(userId, (data.candidates ?? []).slice(0, 3), dto);
  }

  async voice(userId: string, dto: VoiceDto): Promise<RecognitionResult> {
    const audio = Buffer.from(dto.audioBase64, 'base64');
    const candidates = await this.stt.recognize(
      audio,
      dto.mime,
      toLocale(dto.lang),
    );
    return this.finish(userId, candidates, dto);
  }

  private async finish(
    userId: string,
    raw: Array<{ text: string; confidence: number }>,
    ctx: { quizId?: string; version?: number; itemId?: string },
  ): Promise<RecognitionResult> {
    const candidates = raw.map((c) => ({
      text: c.text,
      confidence: Math.max(0, Math.min(1, c.confidence ?? 0)),
      normalized: this.matcher.normalize(c.text),
    }));
    if (!ctx.quizId || !ctx.version || !ctx.itemId)
      return { candidates, matched: null, matchedText: null };

    const version = await this.prisma.quizVersion.findUnique({
      where: { quizId_version: { quizId: ctx.quizId, version: ctx.version } },
      select: {
        doc: true,
        publishedAt: true,
        quiz: { select: { authorId: true } },
      },
    });
    if (!version || (!version.publishedAt && version.quiz.authorId !== userId))
      throw new NotFoundException(coded('NOT_FOUND'));
    const doc = version.doc as unknown as QuizDocument;
    const item = doc.items.find((i) => i.id === ctx.itemId);
    if (!item) throw new NotFoundException(coded('NOT_FOUND'));
    const opts = matchOptionsOf(doc);
    for (const c of candidates) {
      const r = checkAnswer(
        doc,
        item,
        { text: c.text },
        DEFAULT_RULES.tolerance,
      );
      if (r.isCorrect)
        return {
          candidates,
          matched: true,
          matchedText: this.matcher.normalize(c.text, opts),
        };
    }
    return { candidates, matched: false, matchedText: null };
  }
}
