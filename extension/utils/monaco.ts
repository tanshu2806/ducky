import type { SuggestionInfo } from './types';

export function placeSuggestion(
  source: string,
  suggestion: SuggestionInfo,
  indentUnit = '    ',
) {
  const lines = source.split('\n');
  const idx =
    Math.min(Math.max(Math.round(suggestion.line), 1), Math.max(lines.length, 1)) - 1;
  const target = lines[idx] ?? '';
  const replaceBlank = target.trim() === '';

  let ref = replaceBlank ? idx - 1 : idx;
  while (ref >= 0 && (lines[ref] ?? '').trim() === '') ref--;
  const refLine = ref >= 0 ? lines[ref] ?? '' : '';
  const trimmedRef = refLine.trimEnd();
  let indent = refLine.match(/^\s*/)?.[0] ?? '';

  if (trimmedRef.endsWith('{') || trimmedRef.endsWith(':')) {
    indent += indentUnit;
  }

  const rawCode = suggestion.code.replace(/\s+$/, '');
  const alreadyIndented = /^\s/.test(rawCode);
  let text = alreadyIndented ? rawCode : indent + rawCode;

  if (!alreadyIndented && (rawCode.startsWith('}') || rawCode.startsWith(')'))) {
    text = indent.slice(Math.min(indentUnit.length, indent.length)) + rawCode;
  }

  return { lineNumber: idx + 1, replaceBlank, text };
}
