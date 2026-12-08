import { relative } from 'node:path';
import type { IconLocation } from './types.js';

export function formatIconLocations({
  locations,
  cwd,
  maxDisplay = 3,
}: {
  locations: readonly IconLocation[] | undefined;
  cwd: string;
  maxDisplay?: number;
}): string {
  if (!locations?.length) return '';

  const count = Math.min(locations.length, maxDisplay);
  const shown: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const loc = locations[i];
    if (loc) shown.push(`${(relative(cwd, loc.file) || loc.file).replace(/\\/g, '/')}:${loc.line}`);
  }

  if (locations.length > maxDisplay) shown.push(`+${locations.length - maxDisplay} more`);

  return shown.join(', ');
}

export function formatImportedAtSuffix({
  locations,
  cwd,
}: {
  locations: readonly IconLocation[] | undefined;
  cwd: string;
}): string {
  const formatted = formatIconLocations({ locations, cwd });

  return formatted ? ` (imported at ${formatted})` : '';
}

export function formatSuggestionsSuffix(suggestions: readonly string[]): string {
  return suggestions.length > 0 ? ` Did you mean: ${suggestions.join(', ')}?` : '';
}

export function damerauLevenshteinDistance({
  a,
  b,
  maxDistance,
}: {
  a: string;
  b: string;
  maxDistance: number;
}): number {
  const lenA = a.length;
  const lenB = b.length;

  if (a === b) return 0;
  if (Math.abs(lenA - lenB) > maxDistance) return maxDistance + 1;
  if (!lenA || !lenB) return lenA || lenB;

  let prevPrev = new Array<number>(lenB + 1).fill(0);
  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);

  for (let j = 0; j <= lenB; j += 1) prev[j] = j;

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i;
    let rowMin = i;
    const charA = a.charCodeAt(i - 1);
    const prevCharA = i > 1 ? a.charCodeAt(i - 2) : -1;

    for (let j = 1; j <= lenB; j += 1) {
      const charB = b.charCodeAt(j - 1);
      let value = Math.min(
        (prev[j] ?? maxDistance) + 1,
        (curr[j - 1] ?? maxDistance) + 1,
        (prev[j - 1] ?? maxDistance) + (charA === charB ? 0 : 1),
      );

      if (i > 1 && j > 1 && charA === b.charCodeAt(j - 2) && prevCharA === charB) {
        value = Math.min(value, (prevPrev[j - 2] ?? maxDistance) + 1);
      }

      curr[j] = value;
      if (value < rowMin) rowMin = value;
    }

    if (rowMin > maxDistance) return maxDistance + 1;

    [prevPrev, prev, curr] = [prev, curr, prevPrev];
  }

  return prev[lenB] ?? maxDistance + 1;
}

function normalizedTokenKey(value: string): string | null {
  if (!value.includes('-') && !value.includes('_')) return null;

  const tokens = value.split(/[-_]+/).filter(Boolean);

  return tokens.length > 1 ? tokens.sort().join('-') : null;
}

export function suggestIconNames({
  query,
  candidates,
  limit = 3,
}: {
  query: string;
  candidates: Iterable<string>;
  limit?: number;
}): string[] {
  const normalizedQuery = query.trim().toLowerCase();

  if (!normalizedQuery || limit <= 0) return [];

  const qLen = normalizedQuery.length;
  const maxDistance = qLen <= 3 ? 1 : Math.min(4, Math.floor(qLen * 0.5));
  const queryTokenKey = normalizedTokenKey(normalizedQuery);
  const seen = new Set<string>();
  const scored: Array<{ name: string; score: number }> = [];

  for (const rawCandidate of candidates) {
    const candidate = rawCandidate.toLowerCase();

    if (!candidate || candidate === normalizedQuery || seen.has(candidate)) continue;

    seen.add(candidate);

    const isCandPrefix = qLen >= 2 && candidate.startsWith(normalizedQuery);
    const dist = damerauLevenshteinDistance({ a: normalizedQuery, b: candidate, maxDistance });
    let score = Number.POSITIVE_INFINITY;

    if (dist <= maxDistance && dist <= Math.floor(Math.max(qLen, candidate.length) * 0.5)) {
      let shared = 0;
      const limitLen = Math.min(qLen, candidate.length);

      while (shared < limitLen && normalizedQuery.charCodeAt(shared) === candidate.charCodeAt(shared)) shared += 1;

      score = Math.min(
        score,
        dist - (isCandPrefix ? 0.5 : 0) - shared * 0.01 + Math.abs(candidate.length - qLen) * 0.001,
      );
    }

    if (isCandPrefix && qLen >= 3 && candidate.length - qLen <= 20) {
      const boundaryBonus = candidate[qLen] === '-' || candidate[qLen] === '_' ? -0.15 : 0;
      score = Math.min(score, 1.1 + boundaryBonus + (candidate.length - qLen) * 0.05);
    }

    if (
      candidate.length >= 3 &&
      qLen - candidate.length <= 12 &&
      (normalizedQuery.startsWith(`${candidate}-`) || normalizedQuery.startsWith(`${candidate}_`))
    ) {
      score = Math.min(score, 1.35 + (qLen - candidate.length) * 0.05);
    }

    if (queryTokenKey && candidate.length === qLen && normalizedTokenKey(candidate) === queryTokenKey) {
      score = Math.min(score, 1.25);
    }

    if (score < Number.POSITIVE_INFINITY) scored.push({ name: rawCandidate, score });
  }

  scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));

  const results: string[] = [];
  const count = Math.min(scored.length, limit);

  for (let i = 0; i < count; i += 1) {
    const entry = scored[i];
    if (entry) results.push(entry.name);
  }

  return results;
}
