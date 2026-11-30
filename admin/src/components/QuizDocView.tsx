import { useState, type ReactNode } from 'react';
import { API, get } from '../api';

/** The authoring document (contracts/schemas/quiz-document.schema.json), answers included. */
interface Option {
  id: string;
  text?: string;
  mediaId?: string;
}
interface MediaRef {
  id: string;
  assetId: string;
  kind: 'image' | 'audio' | 'video';
  alt?: string;
}
interface Item {
  id: string;
  prompt: { kind: string; text?: string; mediaId?: string };
  input: {
    kind: string;
    options?: Option[];
    correctOptionId?: string;
    correct?: boolean;
    range?: { min: number; max: number; step?: number; unit?: string };
    correctValue?: number;
    correctPoint?: { lat: number; lng: number };
    tolerance?: { abs?: number; pct?: number; km?: number };
    emojiOptions?: string[];
    correctEmoji?: string;
  };
  answer?: { canonical: string; aliases?: string[]; display?: string };
  hint?: string;
  explanation?: string;
  difficulty?: string;
  extra?: boolean;
  group?: string;
  columns?: Record<string, string>;
  poolOptionId?: string;
  regionId?: string;
  orderIndex?: number;
  bucketId?: string;
  mediaId?: string;
}
export interface QuizDoc {
  format: string;
  settings?: { timeLimitSec?: number; defaultInput?: string; allowedInputs?: string[]; layout?: string };
  columns?: Array<{ key: string; label: string; hidden?: boolean }>;
  media?: MediaRef[];
  items: Item[];
  pool?: Option[];
  image?: { mediaId: string };
  regions?: Array<{ id: string; label?: string; svgId?: string }>;
  mapAssetId?: string;
  buckets?: Option[];
}

export function QuizDocView({ doc, lang }: { doc: QuizDoc; lang: string }) {
  const media = new Map((doc.media ?? []).map((m) => [m.id, m]));
  const pool = new Map((doc.pool ?? []).map((o) => [o.id, o]));
  const buckets = new Map((doc.buckets ?? []).map((o) => [o.id, o]));
  const regions = new Map((doc.regions ?? []).map((r) => [r.id, r]));
  const used = new Set(doc.items.map((i) => i.poolOptionId).filter(Boolean));
  const decoys = (doc.pool ?? []).filter((o) => !used.has(o.id));
  const columns = (doc.columns ?? []).filter((c) => !c.hidden);
  const s = doc.settings;
  const optionView = (o: Option | undefined) =>
    !o ? <span className="muted">missing option</span> : o.text ? <bdi>{o.text}</bdi> : <Media id={o.mediaId} media={media} />;

  return (
    <div className="quiz-doc" lang={lang}>
      <p className="muted">
        {doc.format} · {doc.items.length} items
        {s?.timeLimitSec ? ` · ${s.timeLimitSec}s` : ''}
        {s?.layout ? ` · ${s.layout}` : ''}
        {s?.allowedInputs ? ` · inputs: ${s.allowedInputs.join(', ')}` : ''}
      </p>
      {doc.image && (
        <div className="doc-block">
          <div className="muted">Base picture</div>
          <Media id={doc.image.mediaId} media={media} asset />
        </div>
      )}
      {doc.mapAssetId && <p className="muted">Map asset: {doc.mapAssetId}</p>}
      <ol className="items">
        {doc.items.map((item) => (
          <li key={item.id}>
            <div className="prompt">
              <PromptView prompt={item.prompt} media={media} />
              {item.mediaId && <Media id={item.mediaId} media={media} />}
              <span className="tags" dir="ltr">
                {item.group && <span className="pill">{item.group}</span>}
                {item.difficulty && <span className="pill">{item.difficulty}</span>}
                {item.extra && <span className="pill">bonus</span>}
              </span>
            </div>
            {columns.length > 0 && item.columns && (
              <div className="muted">
                {columns
                  .filter((c) => item.columns?.[c.key])
                  .map((c) => (
                    <span key={c.key}>
                      {c.label}: <bdi>{item.columns?.[c.key]}</bdi>{' '}
                    </span>
                  ))}
              </div>
            )}
            <div className="answer">
              <span className="muted">Answer: </span>
              <AnswerView
                item={item}
                optionView={optionView}
                pool={pool}
                buckets={buckets}
                regions={regions}
              />
            </div>
            {item.hint && (
              <div className="muted">
                Hint: <bdi>{item.hint}</bdi>
              </div>
            )}
            {item.explanation && (
              <div className="muted">
                Explanation: <bdi>{item.explanation}</bdi>
              </div>
            )}
          </li>
        ))}
      </ol>
      {decoys.length > 0 && (
        <p>
          <span className="muted">Decoys in the pool: </span>
          {decoys.map((o, i) => (
            <span key={o.id}>
              {i > 0 && ' · '}
              {optionView(o)}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function PromptView({ prompt, media }: { prompt: Item['prompt']; media: Map<string, MediaRef> }) {
  return (
    <>
      {prompt.mediaId && <Media id={prompt.mediaId} media={media} />}
      {prompt.text ? <strong>{prompt.text}</strong> : !prompt.mediaId && <span className="muted">(no prompt)</span>}
      {prompt.kind === 'tts' && <span className="muted"> (read aloud)</span>}
    </>
  );
}

function AnswerView({
  item,
  optionView,
  pool,
  buckets,
  regions,
}: {
  item: Item;
  optionView: (o: Option | undefined) => ReactNode;
  pool: Map<string, Option>;
  buckets: Map<string, Option>;
  regions: Map<string, { id: string; label?: string; svgId?: string }>;
}) {
  const { input, answer } = item;
  const parts: ReactNode[] = [];
  if (answer) {
    parts.push(
      <span key="typed">
        <strong>
          <bdi>{answer.canonical}</bdi>
        </strong>
        {answer.display && answer.display !== answer.canonical && (
          <>
            {' '}
            <span className="muted">(shown as <bdi>{answer.display}</bdi>)</span>
          </>
        )}
        {answer.aliases && answer.aliases.length > 0 && (
          <>
            {' '}
            <span className="muted">also accepts: </span>
            {answer.aliases.map((a, i) => (
              <span key={i}>
                {i > 0 && ', '}
                <bdi>{a}</bdi>
              </span>
            ))}
          </>
        )}
      </span>,
    );
  }
  if (input.options && input.options.length > 0) {
    parts.push(
      <ul key="mcq" className="options">
        {input.options.map((o) => (
          <li key={o.id} className={o.id === input.correctOptionId ? 'correct' : undefined}>
            {o.id === input.correctOptionId ? '✓ ' : '· '}
            {optionView(o)}
          </li>
        ))}
      </ul>,
    );
  }
  if (input.kind === 'true_false' && input.correct !== undefined) parts.push(<strong key="tf">{input.correct ? 'True' : 'False'}</strong>);
  if (input.correctValue !== undefined) {
    const unit = input.range?.unit ? ` ${input.range.unit}` : '';
    const tol = input.tolerance;
    parts.push(
      <span key="slider">
        <strong>
          {input.correctValue}
          {unit}
        </strong>
        {input.range && <span className="muted"> (range {input.range.min} to {input.range.max})</span>}
        {tol && (tol.abs !== undefined || tol.pct !== undefined) && (
          <span className="muted"> ± {tol.abs !== undefined ? `${tol.abs}${unit}` : `${tol.pct}%`}</span>
        )}
      </span>,
    );
  }
  if (input.correctPoint) {
    parts.push(
      <span key="point">
        <strong>
          {input.correctPoint.lat}, {input.correctPoint.lng}
        </strong>
        {input.tolerance?.km !== undefined && <span className="muted"> within {input.tolerance.km} km</span>}
      </span>,
    );
  }
  if (input.correctEmoji) {
    parts.push(
      <span key="emoji">
        <strong>{input.correctEmoji}</strong>
        {input.emojiOptions && <span className="muted"> of {input.emojiOptions.join(' ')}</span>}
      </span>,
    );
  }
  if (item.poolOptionId) parts.push(<strong key="pool">{optionView(pool.get(item.poolOptionId))}</strong>);
  if (item.regionId) {
    const r = regions.get(item.regionId);
    parts.push(
      <strong key="region">
        <bdi>{r?.label ?? r?.svgId ?? item.regionId}</bdi>
      </strong>,
    );
  }
  if (item.orderIndex !== undefined) parts.push(<strong key="order">position {item.orderIndex + 1}</strong>);
  if (item.bucketId) parts.push(<strong key="bucket">{optionView(buckets.get(item.bucketId))}</strong>);
  if (parts.length === 0) return <span className="muted">none recorded</span>;
  return <>{parts}</>;
}

/**
 * Pictures load through the unthrottled cover route (a redirect to the 800 px rendition); audio and
 * video need the asset's signed URL, fetched only when asked for.
 */
function Media({
  id,
  media,
  asset = false,
}: {
  id: string | undefined;
  media: Map<string, MediaRef>;
  asset?: boolean;
}) {
  const ref = id ? (media.get(id) ?? (asset ? { id, assetId: id, kind: 'image' as const } : undefined)) : undefined;
  if (!ref) return <span className="muted">[missing media {id}]</span>;
  if (ref.kind === 'image') {
    return (
      <img
        className="thumb"
        src={`${API}/media/${encodeURIComponent(ref.assetId)}/cover`}
        alt={ref.alt ?? 'Question picture'}
        loading="lazy"
      />
    );
  }
  return <LazyMedia assetId={ref.assetId} kind={ref.kind} />;
}

function LazyMedia({ assetId, kind }: { assetId: string; kind: 'audio' | 'video' }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (url) return kind === 'audio' ? <audio controls src={url} /> : <video className="thumb" controls src={url} />;
  return (
    <span>
      <button
        type="button"
        className="btn small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const view = await get<{ urls?: { original?: string; variants?: Record<string, string> } }>(
              `/media/${encodeURIComponent(assetId)}`,
            );
            const v = view.urls?.variants ?? {};
            const src = v.aac ?? view.urls?.original ?? null;
            if (!src) throw new Error('No playable file yet');
            setUrl(src);
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Loading…' : `Load ${kind}`}
      </button>
      {error && <span className="error"> {error}</span>}
    </span>
  );
}
