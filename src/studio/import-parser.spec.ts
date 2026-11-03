import { parseCsv, parsePaste } from './import-parser';

describe('import parser', () => {
  it('splits pasted lines on tabs, dashes, colons and pipes', () => {
    const items = parsePaste(
      'مصر\tالقاهرة\nالسعودية - الرياض\nلبنان: بيروت\n1. Italy | Rome; Roma\n\nJust an answer',
    );
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({ prompt: 'مصر', answer: 'القاهرة' });
    expect(items[1]).toMatchObject({ prompt: 'السعودية', answer: 'الرياض' });
    expect(items[2]).toMatchObject({ prompt: 'لبنان', answer: 'بيروت' });
    expect(items[3]).toMatchObject({
      prompt: 'Italy',
      answer: 'Rome',
      aliases: ['Roma'],
    });
    expect(items[4]).toMatchObject({ prompt: '', answer: 'Just an answer' });
  });

  it('collects lettered options under the previous prompt and marks the starred one', () => {
    const items = parsePaste(
      'Capital of Peru?\na) Lima *\nb) Quito\nc) Bogotá',
    );
    expect(items).toHaveLength(1);
    expect(items[0].options).toEqual(['Lima', 'Quito', 'Bogotá']);
    expect(items[0].correctIndex).toBe(0);
    expect(items[0].answer).toBe('Lima');
  });

  it('parses CSV with Arabic or English headers', () => {
    const items = parseCsv('السؤال,الإجابة,بدائل\nمصر,القاهرة,كايرو;القاهره\n');
    expect(items[0]).toMatchObject({
      prompt: 'مصر',
      answer: 'القاهرة',
      aliases: ['كايرو', 'القاهره'],
    });
    const mcq = parseCsv(
      'question,options,correct\nBiggest planet?,Mars;Jupiter;Venus,Jupiter\n',
    );
    expect(mcq[0].options).toEqual(['Mars', 'Jupiter', 'Venus']);
    expect(mcq[0].correctIndex).toBe(1);
  });
});
