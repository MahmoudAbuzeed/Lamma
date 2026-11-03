import { NotFoundException } from '@nestjs/common';
import { makePrisma } from '../../test/kit/mocks';
import { AnswerMatchService } from '../answer-match/answer-match.service';
import { RecognitionService } from './recognition.service';

const DOC = {
  version: 1,
  format: 'CLASSIC',
  settings: { defaultInput: 'typed', allowedInputs: ['typed'] },
  items: [
    {
      id: 'i1',
      prompt: { kind: 'text', text: 'مصر' },
      input: { kind: 'typed' },
      answer: { canonical: 'القاهرة', aliases: ['كايرو'] },
    },
  ],
};

function setup(candidates: unknown = []) {
  const prisma = makePrisma();
  const ai = {
    generateJson: jest.fn().mockResolvedValue({ data: { candidates } }),
  };
  const stt = { recognize: jest.fn().mockResolvedValue(candidates) };
  const service = new RecognitionService(
    prisma as any,
    ai as any,
    stt as any,
    new AnswerMatchService(),
  );
  return { service, prisma, ai, stt };
}

const ctx = { quizId: 'q1', version: 1, itemId: 'i1' };

describe('RecognitionService', () => {
  it('handwriting sends the image to the light vision model', async () => {
    const { service, ai } = setup([{ text: 'Cairo', confidence: 0.9 }]);
    const r = await service.handwriting('u1', {
      imageBase64: 'AAAA',
      mime: 'image/png',
      lang: 'en',
    });
    const call = ai.generateJson.mock.calls[0][0];
    expect(call.tier).toBe('light');
    expect(call.images).toEqual([{ base64: 'AAAA', mediaType: 'image/png' }]);
    expect(call.user).toContain('English');
    expect(r).toEqual({
      candidates: [{ text: 'Cairo', confidence: 0.9, normalized: 'cairo' }],
      matched: null,
      matchedText: null,
    });
  });

  it('keeps three candidates and clamps confidence into 0..1', async () => {
    const { service } = setup([
      { text: 'a', confidence: 1.7 },
      { text: 'b', confidence: -2 },
      { text: 'c' },
      { text: 'd', confidence: 0.1 },
    ]);
    const r = await service.handwriting('u1', {
      imageBase64: 'AAAA',
      mime: 'image/png',
    });
    expect(r.candidates.map((c) => [c.text, c.confidence])).toEqual([
      ['a', 1],
      ['b', 0],
      ['c', 0],
    ]);
  });

  it('a reply without candidates yields an empty list', async () => {
    const { service, ai } = setup();
    ai.generateJson.mockResolvedValue({ data: {} });
    const r = await service.handwriting('u1', {
      imageBase64: 'AAAA',
      mime: 'image/png',
    });
    expect(r.candidates).toEqual([]);
  });

  it('voice decodes the clip and asks STT in the request locale', async () => {
    const { service, stt } = setup([{ text: 'القاهره', confidence: 0.8 }]);
    const audio = Buffer.from('RIFF').toString('base64');
    const r = await service.voice('u1', {
      audioBase64: audio,
      mime: 'audio/wav',
      lang: 'ar-EG',
    });
    const [buf, mime, locale] = stt.recognize.mock.calls[0];
    expect((buf as Buffer).toString()).toBe('RIFF');
    expect(mime).toBe('audio/wav');
    expect(locale).toBe('ar-EG');
    expect(r.matched).toBeNull();
  });

  it('needs the full match context before it looks up the quiz', async () => {
    const { service, prisma } = setup([{ text: 'x', confidence: 1 }]);
    await service.handwriting('u1', {
      imageBase64: 'A',
      mime: 'image/png',
      quizId: 'q1',
      itemId: 'i1',
    });
    expect(prisma.quizVersion.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['missing version', null],
    [
      'draft of another author',
      { doc: DOC, publishedAt: null, quiz: { authorId: 'u2' } },
    ],
  ])('404s for a %s', async (_l, row) => {
    const { service, prisma } = setup([{ text: 'x', confidence: 1 }]);
    prisma.quizVersion.findUnique.mockResolvedValue(row);
    await expect(
      service.handwriting('u1', {
        imageBase64: 'A',
        mime: 'image/png',
        ...ctx,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('404s for an unknown item', async () => {
    const { service, prisma } = setup([{ text: 'x', confidence: 1 }]);
    prisma.quizVersion.findUnique.mockResolvedValue({
      doc: DOC,
      publishedAt: new Date(),
      quiz: { authorId: 'a' },
    });
    await expect(
      service.handwriting('u1', {
        imageBase64: 'A',
        mime: 'image/png',
        ...ctx,
        itemId: 'i9',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('the author may match against an unpublished draft', async () => {
    const { service, prisma } = setup([{ text: 'القاهرة', confidence: 1 }]);
    prisma.quizVersion.findUnique.mockResolvedValue({
      doc: DOC,
      publishedAt: null,
      quiz: { authorId: 'u1' },
    });
    const r = await service.handwriting('u1', {
      imageBase64: 'A',
      mime: 'image/png',
      ...ctx,
    });
    expect(r.matched).toBe(true);
    expect(prisma.quizVersion.findUnique.mock.calls[0][0].where).toEqual({
      quizId_version: { quizId: 'q1', version: 1 },
    });
  });

  it('matches the first candidate that is a correct answer', async () => {
    const { service, prisma } = setup([
      { text: 'الجيزة', confidence: 0.9 },
      { text: 'كايرو', confidence: 0.5 },
    ]);
    prisma.quizVersion.findUnique.mockResolvedValue({
      doc: DOC,
      publishedAt: new Date(),
      quiz: { authorId: 'a' },
    });
    const r = await service.voice('u1', {
      audioBase64: 'AA==',
      mime: 'audio/wav',
      ...ctx,
    });
    expect(r.matched).toBe(true);
    expect(r.matchedText).toBe('كايرو');
  });

  it('reports no match when no candidate is right', async () => {
    const { service, prisma } = setup([{ text: 'الجيزة', confidence: 0.9 }]);
    prisma.quizVersion.findUnique.mockResolvedValue({
      doc: DOC,
      publishedAt: new Date(),
      quiz: { authorId: 'a' },
    });
    const r = await service.voice('u1', {
      audioBase64: 'AA==',
      mime: 'audio/wav',
      ...ctx,
    });
    expect(r).toMatchObject({ matched: false, matchedText: null });
    expect(r.candidates).toHaveLength(1);
  });
});
