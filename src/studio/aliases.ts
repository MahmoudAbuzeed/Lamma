import { normalize, DEFAULT_MATCH } from '../answer-match/normalize';

/** Arabic name particles that players write joined or separated. */
const ARABIC_PARTICLES = ['عبد', 'أبو', 'ابو', 'ابن', 'بن', 'آل'];

/**
 * Spelling variants the matcher cannot derive by itself. Hamza, taa marbuta,
 * diacritics, digits and articles are already folded at match time, so only
 * variants that produce a new normalized key are worth storing.
 */
export function ruleAliases(canonical: string): string[] {
  const out = new Set<string>();
  const text = canonical.trim();
  if (!text) return [];

  // "The Godfather (1972)" → "The Godfather"
  const noParen = text.replace(/\s*[(（][^)）]*[)）]\s*$/u, '').trim();
  if (noParen && noParen !== text) out.add(noParen);

  // "Jean-Paul" ↔ "Jean Paul", "Spider-Man" ↔ "Spiderman"
  if (text.includes('-')) {
    out.add(text.replace(/-/g, ' '));
    out.add(text.replace(/-/g, ''));
  }

  // "&" ↔ "and"
  if (/\s&\s/.test(text)) out.add(text.replace(/\s&\s/g, ' and '));
  if (/\sand\s/i.test(text)) out.add(text.replace(/\sand\s/gi, ' & '));

  // "عبد الله" ↔ "عبدالله", "أبو بكر" ↔ "أبوبكر"
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length - 1; i++) {
    if (ARABIC_PARTICLES.includes(words[i])) {
      const joined = [
        ...words.slice(0, i),
        words[i] + words[i + 1],
        ...words.slice(i + 2),
      ];
      out.add(joined.join(' '));
    }
  }
  for (let i = 0; i < words.length; i++) {
    for (const particle of ARABIC_PARTICLES) {
      if (words[i].length > particle.length && words[i].startsWith(particle)) {
        const split = [
          ...words.slice(0, i),
          particle,
          words[i].slice(particle.length),
          ...words.slice(i + 1),
        ];
        out.add(split.join(' '));
      }
    }
  }

  // Persian/Urdu keyboard letters for Arabic answers
  if (/[کی]/.test(text)) out.add(text.replace(/ک/g, 'ك').replace(/ی/g, 'ي'));

  out.delete(text);
  return [...out];
}

/** Drops suggestions whose normalized key already matches the canonical answer or an existing alias. */
export function dedupeAliases(
  canonical: string,
  existing: string[],
  candidates: Array<{ text: string; source: 'rule' | 'ai' }>,
): Array<{ text: string; source: 'rule' | 'ai' }> {
  const seen = new Set(
    [canonical, ...existing].map((t) => normalize(t, DEFAULT_MATCH)),
  );
  const out: Array<{ text: string; source: 'rule' | 'ai' }> = [];
  for (const c of candidates) {
    const text = c.text.trim();
    if (!text || text.length > 80) continue;
    const key = normalize(text, DEFAULT_MATCH);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ text, source: c.source });
  }
  return out;
}
