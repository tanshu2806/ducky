import assert from 'node:assert/strict';
import test from 'node:test';
import {
  recordResultInHistory,
  removeHistoryEntry,
  updateHistoryEntry,
  upsertProblemVisit,
} from '../utils/history.ts';
import { placeSuggestion } from '../utils/monaco.ts';
import {
  extractErrorLine,
  formatTimeAgo,
  parseLeetCodeResult,
} from '../utils/parsers.ts';
import {
  extractProblemSlug,
  formatLanguageLabel,
  isLeetCodeProblemUrl,
  isSettledResult,
} from '../utils/types.ts';

test('URL and language helpers work on LeetCode URLs', () => {
  assert.equal(
    extractProblemSlug('https://leetcode.com/problems/two-sum/description/'),
    'two-sum',
  );
  assert.equal(
    isLeetCodeProblemUrl('https://leetcode.com/problems/lru-cache/'),
    true,
  );
  assert.equal(isLeetCodeProblemUrl('https://leetcode.com/problemset/'), false);
  assert.equal(isSettledResult('Judging'), false);
  assert.equal(isSettledResult('Pending'), false);
  assert.equal(isSettledResult('Accepted'), true);
  assert.equal(formatLanguageLabel('python3'), 'Python3');
  assert.equal(formatLanguageLabel('cpp'), 'C++');
});

test('parseLeetCodeResult extracts Accepted metrics', () => {
  const raw = 'Accepted\nRuntime\n0 ms\nMemory\n16.4 MB\n63 / 63 test cases passed';
  const parsed = parseLeetCodeResult('Accepted', raw, 'submit');
  assert.ok(parsed);
  assert.equal(parsed.status, 'Accepted');
  assert.equal(parsed.runtime, '0 ms');
  assert.equal(parsed.memory, '16.4 MB');
  assert.equal(parsed.passed, 63);
  assert.equal(parsed.total, 63);
  assert.equal(parsed.errorLine, null);
});

test('parseLeetCodeResult extracts Wrong Answer fields', () => {
  const raw = [
    'Wrong Answer',
    'Input',
    'nums = [2,7,11,15]\ntarget = 9',
    'Output',
    '[0,0]',
    'Expected',
    '[0,1]',
    'Stdout',
    'debug 2',
  ].join('\n');
  const parsed = parseLeetCodeResult('Wrong Answer', raw, 'run');
  assert.ok(parsed);
  assert.equal(parsed.status, 'Wrong Answer');
  assert.equal(parsed.input, 'nums = [2,7,11,15]\ntarget = 9');
  assert.equal(parsed.output, '[0,0]');
  assert.equal(parsed.expected, '[0,1]');
  assert.equal(parsed.stdout, 'debug 2');
});

test('parseLeetCodeResult extracts Python Runtime Error line and message', () => {
  const raw =
    'Runtime Error\nLine 4: Char 16\nZeroDivisionError: division by zero\nLast Executed Input\nx = 0';
  const parsed = parseLeetCodeResult('Runtime Error', raw, 'run');
  assert.ok(parsed);
  assert.equal(parsed.errorLine, 4);
  assert.match(parsed.errorMessage ?? '', /ZeroDivisionError/);
  assert.equal(parsed.input, 'x = 0');
});

test('extractErrorLine supports multiple languages', () => {
  assert.equal(extractErrorLine('solution.py, line 12'), 12);
  assert.equal(extractErrorLine('Line 7: error'), 7);
  assert.equal(extractErrorLine('Main.java:19: error: cannot find symbol'), 19);
  assert.equal(extractErrorLine('solution.cpp:25:9: error: expected ;'), 25);
  assert.equal(extractErrorLine('solution.js:8:3'), 8);
});

test('placeSuggestion indents Python and JavaScript properly', () => {
  const py = 'class Solution:\n    def twoSum(self, nums, target):\n';
  const pyPlaced = placeSuggestion(py, { line: 3, code: 'seen = {}' }, '    ');
  assert.equal(pyPlaced.replaceBlank, true);
  assert.equal(pyPlaced.text, '        seen = {}');

  const js = 'function twoSum(nums, target) {\n  return [];\n}';
  const jsPlaced = placeSuggestion(js, { line: 1, code: 'const seen = new Map();' }, '  ');
  assert.equal(jsPlaced.replaceBlank, false);
  assert.equal(jsPlaced.text, '  const seen = new Map();');

  const dedent = placeSuggestion('if (x) {\n  run();\n', { line: 3, code: '}' }, '  ');
  assert.equal(dedent.text, '}');
});

test('history helpers track visits, results, notes, and removal', () => {
  const problem = {
    problemId: 'two-sum',
    title: '1. Two Sum',
    difficulty: 'Easy',
    language: 'Python3',
    statement: 'Find two indices',
    url: 'https://leetcode.com/problems/two-sum/',
  };

  let list = upsertProblemVisit([], problem, 1000);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.attempts, 0);
  assert.equal(list[0]?.solved, false);

  list = recordResultInHistory(
    list,
    problem,
    {
      kind: 'submit',
      status: 'Accepted',
      passed: 63,
      total: 63,
      details: 'Accepted',
      timestamp: 2000,
    },
    2000,
  );
  assert.equal(list[0]?.attempts, 1);
  assert.equal(list[0]?.solved, true);

  list = updateHistoryEntry(list, 'two-sum', {
    complexity: 'O(n) / O(n)',
    notes: 'Use hash map',
  });
  assert.equal(list[0]?.complexity, 'O(n) / O(n)');
  assert.equal(list[0]?.notes, 'Use hash map');

  list = removeHistoryEntry(list, 'two-sum');
  assert.equal(list.length, 0);
});

test('formatTimeAgo formats relative durations', () => {
  assert.equal(formatTimeAgo(10_000, 30_000), 'just now');
  assert.equal(formatTimeAgo(0, 5 * 60_000), '5m ago');
  assert.equal(formatTimeAgo(0, 3 * 3600_000), '3h ago');
  assert.equal(formatTimeAgo(0, 2 * 86400_000), '2d ago');
});
