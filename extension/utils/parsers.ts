import type { ResultInfo } from './types';

const STATUS_MATCHERS: Array<[RegExp, string]> = [
  [/\bAccepted\b/i, 'Accepted'],
  [/\bWrong Answer\b/i, 'Wrong Answer'],
  [/\bRuntime Error\b/i, 'Runtime Error'],
  [/\b(Compile Error|Compilation Error)\b/i, 'Compilation Error'],
  [/\bTime Limit Exceeded\b/i, 'Time Limit Exceeded'],
  [/\bMemory Limit Exceeded\b/i, 'Memory Limit Exceeded'],
  [/\bOutput Limit Exceeded\b/i, 'Output Limit Exceeded'],
  [/\bJudging\b/i, 'Judging'],
  [/\bPending\b/i, 'Pending'],
];

export function parseResultStatus(text: string): string | null {
  for (const [pattern, label] of STATUS_MATCHERS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

function extractSection(text: string, labels: string[], stopLabels: string[]): string | null {
  const startAlt = labels.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const stopAlt = stopLabels.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

  const regex = new RegExp(
    `(?:^|\\n)\\s*(?:${startAlt})\\s*[:=]?\\s*\\n?([\\s\\S]*?)(?=(?:\\n\\s*(?:${stopAlt})\\s*[:=]?\\s*(?:\\n|$))|$)`,
    'i',
  );
  const match = text.match(regex);
  if (!match?.[1]) return null;

  const value = match[1].trim().replace(/\n{3,}/g, '\n\n');
  return value.length > 0 ? value.slice(0, 400) : null;
}

export function extractErrorLine(text: string): number | null {
  const patterns: RegExp[] = [
    /Line\s+(\d+)\s*,\s*Char\s+\d+/i,
    /\bLine\s+(\d+)\s*[:\s]/i,
    /solution\.[a-z0-9]+:(\d+)(?::\d+)?/i,
    /\.py["']?,\s*line\s+(\d+)/i,
    /\.java:(\d+)/i,
    /\.cpp:(\d+)/i,
    /\.js:(\d+)/i,
    /\.ts:(\d+)/i,
    /\.go:(\d+)/i,
    /\.rs:(\d+)/i,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const line = Number(match[1]);
      if (Number.isInteger(line) && line >= 1 && line <= 5000) {
        return line;
      }
    }
  }
  return null;
}

export function extractErrorMessage(text: string, status: string): string | null {
  if (!/error/i.test(status)) return null;

  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const errorLine = lines.find((line) =>
    /(SyntaxError|TypeError|NameError|IndexError|KeyError|ValueError|ZeroDivisionError|AttributeError|RecursionError|ReferenceError|RangeError|NullPointerException|ArrayIndexOutOfBounds|error:|fatal error|segmentation fault|cannot find symbol)/i.test(
      line,
    ),
  );

  if (errorLine) return errorLine.slice(0, 260);
  return null;
}

export function parseLeetCodeResult(
  headerText: string,
  detailsText: string,
  kind: 'run' | 'submit' | 'unknown',
  maxDetailsChars = 1500,
): ResultInfo | null {
  const status = parseResultStatus(headerText);
  if (!status) return null;

  const normalized = detailsText.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const passedMatch = normalized.match(/(\d+)\s*\/\s*(\d+)\s*(?:test ?cases?|tests?)/i);

  const runtimeMatch = normalized.match(/Runtime\s*[:\n\s]*(\d+(?:\.\d+)?\s*ms)/i);
  const memoryMatch = normalized.match(/Memory\s*[:\n\s]*(\d+(?:\.\d+)?\s*(?:MB|KB|GB))/i);

  const stopLabels = [
    'Input',
    'Output',
    'Expected',
    'Stdout',
    'Runtime',
    'Memory',
    'Last Executed Input',
    'Case \\d+',
  ];

  const input = extractSection(
    normalized,
    ['Last Executed Input', 'Input'],
    stopLabels,
  );
  const output = extractSection(normalized, ['Output'], stopLabels);
  const expected = extractSection(normalized, ['Expected'], stopLabels);
  const stdout = extractSection(normalized, ['Stdout'], stopLabels);

  const errorMessage = extractErrorMessage(normalized, status);
  const errorLine = /error/i.test(status) ? extractErrorLine(normalized) : null;

  return {
    kind,
    status,
    passed: passedMatch ? Number(passedMatch[1]) : null,
    total: passedMatch ? Number(passedMatch[2]) : null,
    details: normalized.slice(0, maxDetailsChars),
    timestamp: Date.now(),
    input,
    expected,
    output,
    stdout,
    runtime: runtimeMatch?.[1]?.trim() ?? null,
    memory: memoryMatch?.[1]?.trim() ?? null,
    errorMessage,
    errorLine,
  };
}

export function formatTimeAgo(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
