import { relative } from 'node:path';
import type { IconLocation } from './types.js';

function normalizeDisplayPath(filePath: string, cwd: string): string {
  const rel = relative(cwd, filePath);
  const display = rel || filePath;

  return display.replace(/\\/g, '/');
}

export function formatIconLocations(
  locations: readonly IconLocation[] | undefined,
  cwd: string,
  maxDisplay = 3,
): string {
  if (!locations || locations.length === 0) return '';

  const shown = locations.slice(0, maxDisplay).map(loc => `${normalizeDisplayPath(loc.file, cwd)}:${loc.line}`);
  const remaining = locations.length - shown.length;

  if (remaining > 0) {
    shown.push(`+${remaining} more`);
  }

  return shown.join(', ');
}

export function formatImportedAtSuffix(locations: readonly IconLocation[] | undefined, cwd: string): string {
  const formatted = formatIconLocations(locations, cwd);

  return formatted ? ` (imported at ${formatted})` : '';
}

export function formatSuggestionsSuffix(suggestions: readonly string[]): string {
  return suggestions.length > 0 ? ` Did you mean: ${suggestions.join(', ')}?` : '';
}

export function damerauLevenshteinDistance(a: string, b: string, maxDistance: number): number {
  const lenA = a.length;
  const lenB = b.length;

  if (a === b) return 0;

  if (Math.abs(lenA - lenB) > maxDistance) return maxDistance + 1;

  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  let prevPrev = new Array<number>(lenB + 1).fill(0);
  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);

  for (let j = 0; j <= lenB; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i;
    let rowMin = i;
    const charA = a.charCodeAt(i - 1);
    const prevCharA = i > 1 ? a.charCodeAt(i - 2) : -1;

    for (let j = 1; j <= lenB; j += 1) {
      const charB = b.charCodeAt(j - 1);
      const cost = charA === charB ? 0 : 1;

      const deletion = (prev[j] ?? maxDistance) + 1;
      const insertion = (curr[j - 1] ?? maxDistance) + 1;
      const substitution = (prev[j - 1] ?? maxDistance) + cost;

      let value = deletion < insertion ? deletion : insertion;
      if (substitution < value) value = substitution;

      if (i > 1 && j > 1 && charA === b.charCodeAt(j - 2) && prevCharA === charB) {
        const transposition = (prevPrev[j - 2] ?? maxDistance) + 1;
        if (transposition < value) value = transposition;
      }

      curr[j] = value;
      if (value < rowMin) rowMin = value;
    }

    if (rowMin > maxDistance) return maxDistance + 1;

    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB] ?? maxDistance + 1;
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;

  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) {
    i += 1;
  }

  return i;
}

function normalizedTokenKey(value: string): string | null {
  if (!value.includes('-') && !value.includes('_')) return null;

  const tokens = value.split(/[-_]+/).filter(Boolean);

  if (tokens.length < 2) return null;

  tokens.sort();

  return tokens.join('-');
}

export function suggestIconNames(query: string, candidates: Iterable<string>, limit = 3): string[] {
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
    const isQuerySegmentPrefix =
      candidate.length >= 3 &&
      (normalizedQuery.startsWith(`${candidate}-`) || normalizedQuery.startsWith(`${candidate}_`));

    const maxLen = Math.max(qLen, candidate.length);
    const dist = damerauLevenshteinDistance(normalizedQuery, candidate, maxDistance);

    let score = Number.POSITIVE_INFINITY;

    if (dist <= maxDistance && dist <= Math.floor(maxLen * 0.5)) {
      const sharedPrefix = commonPrefixLength(normalizedQuery, candidate);
      const editScore =
        dist - (isCandPrefix ? 0.5 : 0) - sharedPrefix * 0.01 + Math.abs(candidate.length - qLen) * 0.001;

      if (editScore < score) score = editScore;
    }

    if (isCandPrefix && qLen >= 3 && candidate.length - qLen <= 20) {
      const nextChar = candidate.charCodeAt(qLen);
      const boundaryBonus = nextChar === 45 || nextChar === 95 ? -0.15 : 0;
      const prefixScore = 1.1 + boundaryBonus + (candidate.length - qLen) * 0.05;

      if (prefixScore < score) score = prefixScore;
    }

    if (isQuerySegmentPrefix && qLen - candidate.length <= 12) {
      const segScore = 1.35 + (qLen - candidate.length) * 0.05;

      if (segScore < score) score = segScore;
    }

    if (
      queryTokenKey !== null &&
      candidate.length === qLen &&
      normalizedTokenKey(candidate) === queryTokenKey &&
      1.25 < score
    ) {
      score = 1.25;
    }

    if (score < Number.POSITIVE_INFINITY) {
      scored.push({ name: rawCandidate, score });
    }
  }

  scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));

  return scored.slice(0, limit).map(entry => entry.name);
}
