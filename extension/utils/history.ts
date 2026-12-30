import type { HistoryEntry, ProblemInfo, ResultInfo } from './types';

export const HISTORY_STORAGE_KEY = 'ducky.history.v1';
const MAX_HISTORY_ENTRIES = 100;

export function loadHistory(storage: Storage = localStorage): HistoryEntry[] {
  try {
    const raw = storage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is HistoryEntry => Boolean(item?.problemId))
      .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
  } catch {
    return [];
  }
}

export function saveHistory(
  entries: HistoryEntry[],
  storage: Storage = localStorage,
): void {
  try {
    const trimmed = [...entries]
      .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
      .slice(0, MAX_HISTORY_ENTRIES);
    storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function upsertProblemVisit(
  entries: HistoryEntry[],
  problem: ProblemInfo,
  now = Date.now(),
): HistoryEntry[] {
  if (!problem.problemId || problem.problemId === 'unknown') return entries;

  const idx = entries.findIndex((e) => e.problemId === problem.problemId);
  if (idx >= 0) {
    const existing = entries[idx]!;
    const updated: HistoryEntry = {
      ...existing,
      title: problem.title || existing.title,
      difficulty:
        problem.difficulty && problem.difficulty !== 'Unknown'
          ? problem.difficulty
          : existing.difficulty,
      language:
        problem.language && problem.language !== 'Unknown'
          ? problem.language
          : existing.language,
      url: problem.url || existing.url,
      lastVisitedAt: now,
    };
    const next = [...entries];
    next[idx] = updated;
    return next.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
  }

  const created: HistoryEntry = {
    problemId: problem.problemId,
    title: problem.title || problem.problemId,
    difficulty: problem.difficulty || 'Unknown',
    language: problem.language || 'Unknown',
    url: problem.url,
    solved: false,
    lastStatus: null,
    attempts: 0,
    notes: '',
    complexity: '',
    lastVisitedAt: now,
  };
  return [created, ...entries].slice(0, MAX_HISTORY_ENTRIES);
}

export function recordResultInHistory(
  entries: HistoryEntry[],
  problem: ProblemInfo,
  result: ResultInfo,
  now = Date.now(),
): HistoryEntry[] {
  const base = upsertProblemVisit(entries, problem, now);
  const idx = base.findIndex((e) => e.problemId === problem.problemId);
  if (idx < 0) return base;

  const existing = base[idx]!;
  const solved = existing.solved || result.status === 'Accepted';
  const next = [...base];
  next[idx] = {
    ...existing,
    solved,
    lastStatus: result.status,
    attempts: existing.attempts + 1,
    lastVisitedAt: now,
  };
  return next.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
}

export function updateHistoryEntry(
  entries: HistoryEntry[],
  problemId: string,
  patch: Partial<Pick<HistoryEntry, 'notes' | 'complexity' | 'solved'>>,
): HistoryEntry[] {
  return entries.map((entry) =>
    entry.problemId === problemId ? { ...entry, ...patch } : entry,
  );
}

export function removeHistoryEntry(
  entries: HistoryEntry[],
  problemId: string,
): HistoryEntry[] {
  return entries.filter((entry) => entry.problemId !== problemId);
}
