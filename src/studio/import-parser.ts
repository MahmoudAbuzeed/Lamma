import { parse } from 'csv-parse/sync';

export interface ParsedItem {
  prompt: string;
  answer: string;
  aliases: string[];
  hint?: string;
  options?: string[];
  correctIndex?: number;
}

const SEPARATORS = [
  '\t',
  ' | ',
  ' - ',
  ' – ',
  ' — ',
  ' : ',
  ': ',
  ' = ',
  '؟ ',
  '? ',
];

/** One line → prompt/answer using the first separator that splits it in two. */
export function parseLine(line: string): ParsedItem | null {
  const trimmed = line.trim().replace(/^\d+[.)-]\s*/, '');
  if (!trimmed) return null;
  for (const sep of SEPARATORS) {
    const idx = trimmed.indexOf(sep);
    if (idx > 0 && idx < trimmed.length - sep.length) {
      const prompt = trimmed
        .slice(0, idx + (sep.startsWith('؟') || sep.startsWith('?') ? 1 : 0))
        .trim();
      const rest = trimmed.slice(idx + sep.length).trim();
      const [answer, ...aliases] = rest.split(/\s*[;/،]\s*/).filter(Boolean);
      if (!answer) continue;
      return { prompt, answer, aliases };
    }
  }
  // No separator: treat the whole line as an answer-only item (Classic list quizzes).
  return { prompt: '', answer: trimmed, aliases: [] };
}

/** Pasted text: lines, blank lines ignored. Lines of the form "a) b) c)" after a prompt become options. */
export function parsePaste(text: string): ParsedItem[] {
  const out: ParsedItem[] = [];
  const lines = text.replace(/\r/g, '').split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const option = /^\s*(?:[a-dA-Dأ-د][.)-]|[*✓✔])\s*(.+)$/.exec(line);
    if (option && out.length) {
      const last = out[out.length - 1];
      // The previous line was a bare question (parsed as answer-only): make it the prompt.
      if (!last.prompt && last.answer && !last.options?.length) {
        last.prompt = last.answer;
        last.answer = '';
      }
      last.options = [
        ...(last.options ?? []),
        option[1].replace(/\s*[*✓✔]$/, '').trim(),
      ];
      if (/[*✓✔]/.test(line)) last.correctIndex = last.options.length - 1;
      if (last.correctIndex !== undefined)
        last.answer = last.options[last.correctIndex];
      continue;
    }
    const item = parseLine(line);
    if (item) out.push(item);
  }
  return out;
}

const HEADER_ALIASES: Record<string, keyof ParsedItem | 'correct'> = {
  prompt: 'prompt',
  question: 'prompt',
  q: 'prompt',
  السؤال: 'prompt',
  سؤال: 'prompt',
  answer: 'answer',
  a: 'answer',
  الإجابة: 'answer',
  الاجابة: 'answer',
  جواب: 'answer',
  aliases: 'aliases',
  alt: 'aliases',
  بدائل: 'aliases',
  hint: 'hint',
  تلميح: 'hint',
  options: 'options',
  choices: 'options',
  خيارات: 'options',
  correct: 'correct',
  الصحيح: 'correct',
};

/** CSV with a header row; unknown columns are ignored, missing ones tolerated. */
export function parseCsv(csv: string): ParsedItem[] {
  const rows: Record<string, string>[] = parse(csv, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
    bom: true,
  });
  const out: ParsedItem[] = [];
  for (const row of rows) {
    const mapped: Partial<ParsedItem> & { correct?: string } = {};
    for (const [col, value] of Object.entries(row)) {
      const key = HEADER_ALIASES[col.trim().toLowerCase()];
      if (!key) continue;
      if (key === 'aliases')
        mapped.aliases = value.split(/\s*[;|،]\s*/).filter(Boolean);
      else if (key === 'options')
        mapped.options = value.split(/\s*[;|،]\s*/).filter(Boolean);
      else (mapped as Record<string, unknown>)[key] = value;
    }
    if (!mapped.answer && !mapped.options) continue;
    const item: ParsedItem = {
      prompt: mapped.prompt ?? '',
      answer: mapped.answer ?? '',
      aliases: mapped.aliases ?? [],
      hint: mapped.hint,
      options: mapped.options,
    };
    if (mapped.options && mapped.correct) {
      const idx = mapped.options.findIndex(
        (o) => o.toLowerCase() === mapped.correct!.toLowerCase(),
      );
      item.correctIndex = idx >= 0 ? idx : Number(mapped.correct) - 1;
      if (!item.answer && item.correctIndex >= 0)
        item.answer = mapped.options[item.correctIndex];
    }
    out.push(item);
  }
  return out;
}
