export type MentorMode = 'mentor' | 'interview' | 'explain';

export type QuickAction = 'hint' | 'review' | 'complexity' | 'dry_run';

export interface ProblemInfo {
  problemId: string;
  title: string;
  difficulty: string;
  language: string;
  statement: string;
  url: string;
}

export interface CodeInfo {
  code: string;
  language: string;
  lineCount: number;
  cursorLine: number;
  cursorColumn?: number;
  selectedCode?: string;
}

export interface ResultInfo {
  kind: 'run' | 'submit' | 'unknown';
  status: string;
  passed: number | null;
  total: number | null;
  details: string;
  timestamp: number;
  input?: string | null;
  expected?: string | null;
  output?: string | null;
  stdout?: string | null;
  runtime?: string | null;
  memory?: string | null;
  errorMessage?: string | null;
  errorLine?: number | null;
}

export interface SuggestionInfo {
  line: number;
  code: string;
}

export interface HighlightInfo {
  line: number;
  note: string;
}

export interface TabSnapshot {
  problem: ProblemInfo | null;
  code: CodeInfo | null;
  result: ResultInfo | null;
  suggestion: SuggestionInfo | null;
  highlight: HighlightInfo | null;
}

export interface TranscriptEntry {
  id: string;
  speaker: 'you' | 'ducky';
  text: string;
  final: boolean;
}

export interface HistoryEntry {
  problemId: string;
  title: string;
  difficulty: string;
  language: string;
  url: string;
  solved: boolean;
  lastStatus: string | null;
  attempts: number;
  notes: string;
  complexity: string;
  lastVisitedAt: number;
}

export type ServerHealth = 'checking' | 'online' | 'offline';

export function extractProblemSlug(url: string | undefined | null): string {
  if (!url) return 'unknown';

  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const index = parts.indexOf('problems');

    return index >= 0 ? parts[index + 1] || 'unknown' : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function isLeetCodeProblemUrl(url: string | undefined | null): boolean {
  if (!url) return false;

  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'leetcode.com' &&
      /^\/problems\/[^/]+/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function isSettledResult(status: string | undefined | null): boolean {
  if (!status) return false;
  return !/^(pending|judging|waiting)$/i.test(status.trim());
}

export function formatLanguageLabel(language: string | undefined | null): string {
  if (!language) return 'Unknown';
  const key = language.trim().toLowerCase();

  const map: Record<string, string> = {
    python: 'Python',
    python3: 'Python3',
    javascript: 'JavaScript',
    typescript: 'TypeScript',
    java: 'Java',
    cpp: 'C++',
    'c++': 'C++',
    c: 'C',
    csharp: 'C#',
    'c#': 'C#',
    go: 'Go',
    rust: 'Rust',
    kotlin: 'Kotlin',
    swift: 'Swift',
    ruby: 'Ruby',
    php: 'PHP',
    scala: 'Scala',
    dart: 'Dart',
  };

  return map[key] || language.trim();
}
