/**
 * Pure helpers over the quiz document (contracts/schemas/quiz-document.schema.json):
 * semantic validation beyond JSON Schema, client sanitization (answers stripped),
 * answer-key computation and server-side checking of a submitted payload.
 * Shared by QuizService, the match engine and the seed scripts.
 */
import { createHash, randomBytes } from 'crypto';
import type { Difficulty, QuizFormat } from '@prisma/client';
import {
  DEFAULT_MATCH,
  MatchOptions,
  hashKey,
  keysFor,
  matchTyped,
  normalize,
} from '../answer-match/normalize';
import { closenessFromDistance, closenessFromPin } from '../scoring/scoring';

export type InputKind =
  | 'typed'
  | 'mcq'
  | 'true_false'
  | 'handwriting'
  | 'voice'
  | 'tap_region'
  | 'drag_order'
  | 'drag_bucket'
  | 'slider'
  | 'point_map'
  | 'emoji';

export type PromptKind = 'text' | 'image' | 'audio' | 'tts' | 'emoji' | 'video';

export interface Prompt {
  kind: PromptKind;
  text?: string;
  mediaId?: string;
  ttsVoice?: string;
  durationMs?: number;
}

export interface Option {
  id: string;
  text?: string;
  mediaId?: string;
}

export interface AnswerSpec {
  canonical: string;
  aliases?: string[];
  display?: string;
}

export interface ItemInput {
  kind: InputKind;
  options?: Option[];
  correctOptionId?: string;
  correct?: boolean;
  range?: { min: number; max: number; step?: number; unit?: string };
  correctValue?: number;
  correctPoint?: { lat: number; lng: number };
  tolerance?: { abs?: number; pct?: number; km?: number };
  emojiOptions?: string[];
  correctEmoji?: string;
}

export interface Item {
  id: string;
  prompt: Prompt;
  input: ItemInput;
  answer?: AnswerSpec;
  hint?: string;
  explanation?: string;
  difficulty?: Difficulty;
  extra?: boolean;
  group?: string;
  columns?: Record<string, string>;
  poolOptionId?: string;
  regionId?: string;
  orderIndex?: number;
  bucketId?: string;
  gridCells?: Array<[number, number]>;
  mediaId?: string;
}

export interface Region {
  id: string;
  svgId?: string;
  shape?: {
    type: 'rect' | 'polygon' | 'circle';
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    r?: number;
    points?: Array<[number, number]>;
  };
  label?: string;
}

export interface GridCell {
  row: number;
  col: number;
  block?: boolean;
  number?: number;
  answer?: string;
}

export interface QuizDocument {
  version: 1;
  format: QuizFormat;
  settings: {
    timeLimitSec?: number;
    defaultInput: InputKind;
    allowedInputs: InputKind[];
    showHints?: boolean;
    shuffleItems?: boolean;
    shuffleOptions?: boolean;
    typedMatching?: Partial<MatchOptions>;
    /** CLASSIC only: `paged` asks one question at a time; `list` (the default) shows them all. */
    layout?: 'list' | 'paged';
  };
  columns?: Array<{ key: string; label: string; hidden?: boolean }>;
  media?: Array<{
    id: string;
    assetId: string;
    kind: 'image' | 'audio' | 'video';
    alt?: string;
    startMs?: number;
    endMs?: number;
  }>;
  items: Item[];
  pool?: Option[];
  image?: { mediaId: string; width: number; height: number };
  regions?: Region[];
  mapAssetId?: string;
  grid?: {
    rows: number;
    cols: number;
    cells: GridCell[];
    clues?: { across?: Clue[]; down?: Clue[] };
  };
  buckets?: Option[];
}

export interface Clue {
  number: number;
  text: string;
  itemId: string;
}

export const TEXT_INPUTS: InputKind[] = ['typed', 'handwriting', 'voice'];

/** Which inputs each format may use. The first entry is the natural default. */
export const FORMAT_INPUTS: Record<QuizFormat, InputKind[]> = {
  CLASSIC: [
    'typed',
    'handwriting',
    'voice',
    'mcq',
    'true_false',
    'slider',
    'emoji',
  ],
  MULTIPLE_CHOICE: ['mcq', 'true_false', 'voice', 'emoji', 'slider'],
  CLICKABLE: ['tap_region'],
  PICTURE_CLICK: ['tap_region'],
  MAP: ['tap_region', 'point_map'],
  GRID: ['typed', 'handwriting'],
  ORDER_UP: ['drag_order'],
  SORTABLE: ['drag_bucket'],
  SLIDESHOW: [
    'typed',
    'handwriting',
    'voice',
    'mcq',
    'true_false',
    'slider',
    'emoji',
  ],
  PICTURE_BOX: ['typed', 'handwriting', 'voice', 'mcq'],
};

export function matchOptionsOf(doc: QuizDocument): MatchOptions {
  return { ...DEFAULT_MATCH, ...(doc.settings.typedMatching ?? {}) };
}

/** Semantic checks the JSON Schema cannot express. Returns human-readable errors. */
export function validateDocumentSemantics(doc: QuizDocument): string[] {
  const errors: string[] = [];
  const allowed = FORMAT_INPUTS[doc.format] ?? [];
  const ids = new Set<string>();
  const mediaIds = new Set((doc.media ?? []).map((m) => m.id));
  const poolIds = new Set((doc.pool ?? []).map((o) => o.id));
  const regionIds = new Set((doc.regions ?? []).map((r) => r.id));
  const bucketIds = new Set((doc.buckets ?? []).map((b) => b.id));

  for (const input of doc.settings.allowedInputs) {
    if (!allowed.includes(input))
      errors.push(`input "${input}" is not allowed for ${doc.format}`);
  }
  if (!doc.settings.allowedInputs.includes(doc.settings.defaultInput)) {
    errors.push('settings.defaultInput must be in settings.allowedInputs');
  }

  const orderIdx = new Set<number>();
  doc.items.forEach((item, i) => {
    const where = `items[${i}] (${item.id})`;
    if (ids.has(item.id)) errors.push(`${where}: duplicate item id`);
    ids.add(item.id);
    if (!doc.settings.allowedInputs.includes(item.input.kind)) {
      errors.push(`${where}: input "${item.input.kind}" not in allowedInputs`);
    }
    if (item.prompt.mediaId && !mediaIds.has(item.prompt.mediaId)) {
      errors.push(
        `${where}: prompt.mediaId "${item.prompt.mediaId}" not in media`,
      );
    }
    if (item.mediaId && !mediaIds.has(item.mediaId)) {
      errors.push(`${where}: mediaId "${item.mediaId}" not in media`);
    }
    if (TEXT_INPUTS.includes(item.input.kind) && !item.answer?.canonical) {
      errors.push(`${where}: typed/handwriting/voice items need an answer`);
    }
    if (item.input.kind === 'mcq') {
      const opts = item.input.options ?? [];
      if (!opts.some((o) => o.id === item.input.correctOptionId)) {
        errors.push(`${where}: correctOptionId must be one of the options`);
      }
      for (const o of opts) {
        if (o.mediaId && !mediaIds.has(o.mediaId))
          errors.push(`${where}: option media "${o.mediaId}" not in media`);
      }
    }
    if (item.input.kind === 'slider') {
      const r = item.input.range;
      const v = item.input.correctValue;
      if (r && v !== undefined && (v < r.min || v > r.max))
        errors.push(`${where}: correctValue outside range`);
    }
    if (item.input.kind === 'emoji') {
      if (
        !(item.input.emojiOptions ?? []).includes(item.input.correctEmoji ?? '')
      ) {
        errors.push(`${where}: correctEmoji must be one of emojiOptions`);
      }
    }
    switch (doc.format) {
      case 'CLICKABLE':
        if (!item.poolOptionId || !poolIds.has(item.poolOptionId))
          errors.push(`${where}: poolOptionId must reference the pool`);
        break;
      case 'PICTURE_CLICK':
      case 'MAP':
        if (
          item.input.kind === 'tap_region' &&
          (!item.regionId || !regionIds.has(item.regionId))
        ) {
          errors.push(`${where}: regionId must reference regions`);
        }
        if (item.input.kind === 'point_map' && !item.input.correctPoint)
          errors.push(`${where}: point_map needs correctPoint`);
        break;
      case 'ORDER_UP':
        if (item.orderIndex === undefined)
          errors.push(`${where}: orderIndex required`);
        else if (orderIdx.has(item.orderIndex))
          errors.push(`${where}: duplicate orderIndex`);
        else orderIdx.add(item.orderIndex);
        break;
      case 'SORTABLE':
        if (!item.bucketId || !bucketIds.has(item.bucketId))
          errors.push(`${where}: bucketId must reference buckets`);
        break;
      case 'GRID':
        if (!item.gridCells?.length)
          errors.push(`${where}: gridCells required`);
        break;
      case 'SLIDESHOW':
      case 'PICTURE_BOX':
        if (!item.mediaId && !item.prompt.mediaId)
          errors.push(`${where}: a picture is required`);
        break;
      default:
        break;
    }
  });

  // checkAnswer reads order[orderIndex], so the indices must be exactly 0..n-1.
  if (
    doc.format === 'ORDER_UP' &&
    [...orderIdx].some(
      (n) => !Number.isInteger(n) || n < 0 || n >= doc.items.length,
    )
  ) {
    errors.push(
      `orderIndex values must be 0..${doc.items.length - 1} with no gaps`,
    );
  }
  if (doc.format === 'MAP') {
    for (const r of doc.regions ?? [])
      if (!r.svgId) errors.push(`region ${r.id}: svgId required for MAP`);
  }
  if (doc.format === 'PICTURE_CLICK') {
    for (const r of doc.regions ?? [])
      if (!r.shape)
        errors.push(`region ${r.id}: shape required for PICTURE_CLICK`);
  }
  if (doc.format === 'GRID' && doc.grid) {
    for (const c of doc.grid.cells) {
      if (c.row >= doc.grid.rows || c.col >= doc.grid.cols)
        errors.push(`grid cell (${c.row},${c.col}) outside the grid`);
    }
  }
  return errors;
}

export interface AnswerKeys {
  salt: string;
  /** itemId → hashed keys (typed/handwriting/voice, mcq, true_false, tap_region, emoji, drag_bucket). */
  items: Record<string, string[]>;
  /** itemId → hashed correct order (drag_order) as one key. */
}

const SECRET_ITEM_FIELDS: Array<keyof Item> = [
  'answer',
  'regionId',
  'orderIndex',
  'bucketId',
  'gridCells',
  'poolOptionId',
  // Usually states the answer; it travels with the reveal instead.
  'explanation',
];
const SECRET_INPUT_FIELDS: Array<keyof ItemInput> = [
  'correctOptionId',
  'correct',
  'correctValue',
  'correctPoint',
  'correctEmoji',
];

/** The client copy: no answers anywhere. */
export function sanitizeDocument(doc: QuizDocument): QuizDocument {
  const clone = JSON.parse(JSON.stringify(doc)) as QuizDocument;
  for (const item of clone.items) {
    for (const f of SECRET_ITEM_FIELDS) delete item[f];
    for (const f of SECRET_INPUT_FIELDS) delete item.input[f];
    // PICTURE_BOX: the picture is the reward for a correct answer.
    if (clone.format === 'PICTURE_BOX') delete item.mediaId;
  }
  // Authors list the pictures in item order, which would pair each box with
  // its picture; an order derived from the ids alone carries no such link.
  if (clone.format === 'PICTURE_BOX' && clone.media)
    clone.media = clone.media
      .map((m) => ({ m, k: createHash('sha256').update(m.id).digest('hex') }))
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
      .map(({ m }) => m);
  if (clone.grid) for (const c of clone.grid.cells) delete c.answer;
  return clone;
}

function discreteKey(item: Item, opts: MatchOptions): string[] {
  const inp = item.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return item.answer ? keysFor(item.answer, opts) : [];
    case 'mcq':
      return inp.correctOptionId ? [`opt:${inp.correctOptionId}`] : [];
    case 'true_false':
      return [`tf:${inp.correct ? 1 : 0}`];
    case 'tap_region':
      return item.regionId
        ? [`region:${item.regionId}`]
        : item.poolOptionId
          ? [`pool:${item.poolOptionId}`]
          : [];
    case 'emoji':
      return inp.correctEmoji
        ? [`emoji:${normalize(inp.correctEmoji, opts) || inp.correctEmoji}`]
        : [];
    case 'drag_bucket':
      return item.bucketId ? [`bucket:${item.bucketId}`] : [];
    case 'drag_order':
      return item.orderIndex !== undefined ? [`order:${item.orderIndex}`] : [];
    default:
      return [];
  }
}

export function computeAnswerKeys(
  doc: QuizDocument,
  salt = randomBytes(12).toString('hex'),
): AnswerKeys {
  const opts = matchOptionsOf(doc);
  const items: Record<string, string[]> = {};
  for (const item of doc.items) {
    const keys = discreteKey(item, opts);
    if (keys.length) items[item.id] = keys.map((k) => hashKey(k, salt));
  }
  return { salt, items };
}

export type AnswerPayload =
  | { text: string }
  | { optionId: string }
  | { value: boolean | number }
  | { regionId: string }
  | { order: string[] }
  | { assignments: Record<string, string> }
  | { lat: number; lng: number }
  | { emoji: string };

export interface CheckResult {
  isCorrect: boolean;
  /** 1 for discrete inputs; 0..1 for slider/point_map. */
  closeness: number;
  matchedKey?: string;
}

function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * How far from its place a pin still scores. A question about one country asks
 * for less than the mode allows (`tolerance.km`), never for more.
 */
const pinReachKm = (inp: ItemInput, modeKm: number) =>
  Math.min(inp.tolerance?.km || modeKm, modeKm);

/** Server-authoritative check of one submitted payload against the full document. */
export function checkAnswer(
  doc: QuizDocument,
  item: Item,
  payload: AnswerPayload,
  tolerance: { sliderPct: number; mapKm: number; mapReachKm?: number },
): CheckResult {
  const opts = matchOptionsOf(doc);
  const p = payload as Record<string, unknown>;
  const inp = item.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice': {
      if (typeof p.text !== 'string' || !item.answer)
        return { isCorrect: false, closeness: 0 };
      const r = matchTyped(p.text, item.answer, opts);
      return {
        isCorrect: r.matched,
        closeness: r.matched ? 1 : 0,
        matchedKey: r.key,
      };
    }
    case 'mcq': {
      const ok =
        typeof p.optionId === 'string' && p.optionId === inp.correctOptionId;
      return { isCorrect: ok, closeness: ok ? 1 : 0 };
    }
    case 'true_false': {
      const ok = typeof p.value === 'boolean' && p.value === inp.correct;
      return { isCorrect: ok, closeness: ok ? 1 : 0 };
    }
    case 'tap_region': {
      const expected = item.regionId ?? item.poolOptionId;
      const ok = typeof p.regionId === 'string' && p.regionId === expected;
      return { isCorrect: ok, closeness: ok ? 1 : 0 };
    }
    case 'emoji': {
      const ok = typeof p.emoji === 'string' && p.emoji === inp.correctEmoji;
      return { isCorrect: ok, closeness: ok ? 1 : 0 };
    }
    case 'drag_bucket': {
      const assignments = (p.assignments ?? {}) as Record<string, string>;
      const ok =
        typeof item.bucketId === 'string' &&
        assignments[item.id] === item.bucketId;
      return { isCorrect: ok, closeness: ok ? 1 : 0 };
    }
    case 'drag_order': {
      const order = Array.isArray(p.order) ? (p.order as string[]) : [];
      const ok = order[item.orderIndex ?? -1] === item.id;
      return { isCorrect: ok, closeness: ok ? 1 : 0 };
    }
    case 'slider': {
      if (typeof p.value !== 'number' || inp.correctValue === undefined)
        return { isCorrect: false, closeness: 0 };
      const range = inp.range
        ? inp.range.max - inp.range.min
        : Math.abs(inp.correctValue) || 1;
      const tol =
        inp.tolerance?.abs ??
        (range * (inp.tolerance?.pct ?? tolerance.sliderPct)) / 100;
      const closeness = closenessFromDistance(
        Math.abs(p.value - inp.correctValue),
        tol,
      );
      return { isCorrect: closeness > 0, closeness };
    }
    case 'point_map': {
      if (
        typeof p.lat !== 'number' ||
        typeof p.lng !== 'number' ||
        !inp.correctPoint
      )
        return { isCorrect: false, closeness: 0 };
      const km = haversineKm({ lat: p.lat, lng: p.lng }, inp.correctPoint);
      const closeness = tolerance.mapReachKm
        ? closenessFromPin(km, pinReachKm(inp, tolerance.mapReachKm))
        : closenessFromDistance(km, inp.tolerance?.km ?? tolerance.mapKm);
      return { isCorrect: closeness > 0, closeness };
    }
    default:
      return { isCorrect: false, closeness: 0 };
  }
}

/** What to show on reveal for an item, plus its picture (the PICTURE_BOX reward). */
export function revealFor(item: Item): unknown {
  const answer = answerReveal(item);
  return item.mediaId ? { ...answer, mediaId: item.mediaId } : answer;
}

function answerReveal(item: Item): Record<string, unknown> {
  const inp = item.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return { text: item.answer?.display ?? item.answer?.canonical };
    case 'mcq':
      return { optionId: inp.correctOptionId };
    case 'true_false':
      return { value: inp.correct };
    case 'tap_region':
      return { regionId: item.regionId ?? item.poolOptionId };
    case 'emoji':
      return { emoji: inp.correctEmoji };
    case 'drag_bucket':
      return { bucketId: item.bucketId };
    case 'drag_order':
      return { orderIndex: item.orderIndex };
    case 'slider':
      return { value: inp.correctValue };
    case 'point_map':
      return { point: inp.correctPoint };
    default:
      return {};
  }
}

export function itemDifficulty(item: Item, fallback: Difficulty): Difficulty {
  return item.difficulty ?? fallback;
}
