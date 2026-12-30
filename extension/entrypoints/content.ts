import {
  type CodeInfo,
  type HighlightInfo,
  type ProblemInfo,
  type ResultInfo,
  type SuggestionInfo,
  type TabSnapshot,
  extractProblemSlug,
  formatLanguageLabel,
  isSettledResult,
} from '../utils/types';
import { parseLeetCodeResult, parseResultStatus } from '../utils/parsers';

const CONTENT_SOURCE = 'ducky-content-script';
const BRIDGE_SOURCE = 'ducky-monaco-bridge';
const MAX_STATEMENT_CHARS = 4000;
const MAX_RESULT_CHARS = 1500;
const RUN_TIMEOUT_MS = 25000;

export default defineContentScript({
  matches: ['https://leetcode.com/problems/*'],

  main(ctx) {
    console.log('[Ducky] LeetCode content script active');

    let currentProblemId = extractProblemSlug(window.location.href);
    let currentProblem: ProblemInfo | null = null;
    let currentCode: CodeInfo | null = null;
    let currentResult: ResultInfo | null = null;
    let currentSuggestion: SuggestionInfo | null = null;
    let currentHighlight: HighlightInfo | null = null;

    let lastProblemSnapshot = '';
    let lastResultSnapshot = '';
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingRunWaiters: Array<{
      resolve: (result: ResultInfo) => void;
      reject: (error: Error) => void;
    }> = [];
    let runInProgress = false;

    function postToBridge(type: string, payload?: unknown) {
      window.postMessage(
        {
          source: CONTENT_SOURCE,
          type,
          payload,
        },
        window.location.origin,
      );
    }

    function safeSend(type: string, payload?: unknown) {
      browser.runtime
        .sendMessage({ type, payload })
        .catch((error) => {
          console.debug(`[Ducky] ${type}:`, error);
        });
    }

    function isVisible(el: Element): boolean {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    function detectTitle(problemId: string): string {
      const titleCandidates = [
        ...Array.from(document.querySelectorAll('div.text-title-large a, h1')),
        ...Array.from(
          document.querySelectorAll(`a[href^="/problems/${problemId}"]`),
        ),
      ].filter((el) => isVisible(el));

      const numbered = titleCandidates
        .map((el) => el.textContent?.trim() || '')
        .find((text) => /^\d+\.\s+/.test(text));

      if (numbered) return numbered;

      const fallback = titleCandidates
        .map((el) => el.textContent?.trim() || '')
        .find((text) => text.length > 0 && text.length < 160 && !/^(Description|Editorial|Solutions|Submissions)$/i.test(text));

      return fallback || problemId.replace(/-/g, ' ');
    }

    function detectDifficulty(): string {
      const labels = new Set(['Easy', 'Medium', 'Hard']);
      const el = Array.from(document.querySelectorAll('div, span, button')).find(
        (element) => {
          if (!isVisible(element)) return false;
          if (element.closest('[data-track-load="description_content"]')) return false;
          const text = element.textContent?.trim() || '';
          return labels.has(text);
        },
      );

      return el?.textContent?.trim() || 'Unknown';
    }

    function detectLanguage(): string {
      const languagePattern =
        /^(Python3?|JavaScript|TypeScript|Java|C\+\+|C|C#|Go|Rust|Kotlin|Swift|Ruby|PHP|Scala|Dart)$/i;

      const button = Array.from(
        document.querySelectorAll('button, [role="button"]'),
      ).find((el) => {
        if (!isVisible(el)) return false;
        if (el.closest('[data-track-load="description_content"]')) return false;
        const text = el.textContent?.trim() || '';
        return languagePattern.test(text);
      });

      if (button?.textContent) {
        return formatLanguageLabel(button.textContent);
      }

      if (currentCode?.language) {
        return formatLanguageLabel(currentCode.language);
      }

      return 'Unknown';
    }

    function detectStatement(): string {
      const selectors = [
        '[data-track-load="description_content"]',
        'div[class*="question-content"]',
        'div.elfjS',
      ];

      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el || !isVisible(el)) continue;

        const text = (el as HTMLElement).innerText || el.textContent || '';
        const cleaned = text
          .replace(/\u00a0/g, ' ')
          .replace(/\r/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

        if (cleaned.length > 0) {
          return cleaned.slice(0, MAX_STATEMENT_CHARS);
        }
      }

      return '';
    }

    function detectProblem(): ProblemInfo {
      const problemId = extractProblemSlug(window.location.href);
      return {
        problemId,
        title: detectTitle(problemId),
        difficulty: detectDifficulty(),
        language: detectLanguage(),
        statement: detectStatement(),
        url: window.location.href,
      };
    }

    function sendProblemUpdate(force = false) {
      const payload = detectProblem();
      const snapshot = JSON.stringify(payload);
      if (!force && snapshot === lastProblemSnapshot) return;

      lastProblemSnapshot = snapshot;
      currentProblem = payload;
      safeSend('DUCKY_PROBLEM_UPDATE', payload);
    }

    function detectResult(force = false) {
      const submissionSelectors = [
        '[data-e2e-locator="submission-result"]',
        '[class*="submission-result"]',
        '[class*="SubmissionResult"]',
      ];
      const runSelectors = [
        '[data-e2e-locator="console-result"]',
        '[data-e2e-locator="console-test-result"]',
        '[data-e2e-locator*="result"]',
        '[class*="result-container"]',
        '[class*="resultContainer"]',
      ];

      const collect = (selectors: string[], kind: 'run' | 'submit') =>
        Array.from(document.querySelectorAll(selectors.join(',')))
          .filter((el) => {
            if (!isVisible(el)) return false;
            if (el.closest('[data-track-load="description_content"]')) return false;
            if (el.closest('.monaco-editor')) return false;
            const text = (el as HTMLElement).innerText?.trim() || el.textContent?.trim() || '';
            return text.length > 0 && text.length < 6000;
          })
          .map((el) => {
            const headerText = (el as HTMLElement).innerText?.trim() || el.textContent?.trim() || '';
            // Grab a slightly richer nearby container for test case input/expected/output/metrics.
            let detailsEl: Element = el;
            let parent: Element | null = el.parentElement;
            for (let i = 0; i < 4 && parent; i++) {
              const parentText = (parent as HTMLElement).innerText?.trim() || '';
              if (parentText.length > headerText.length && parentText.length <= 3200) {
                detailsEl = parent;
              }
              parent = parent.parentElement;
            }
            const details =
              (detailsEl as HTMLElement).innerText || detailsEl.textContent || '';

            return { kind, headerText, details };
          })
          .filter((entry) => parseResultStatus(entry.headerText) !== null);

      const candidates = [
        ...collect(submissionSelectors, 'submit'),
        ...collect(runSelectors, 'run'),
      ].sort((a, b) => a.headerText.length - b.headerText.length);

      const best = candidates[0];
      if (!best) return;

      const payload = parseLeetCodeResult(
        best.headerText,
        best.details,
        best.kind,
        MAX_RESULT_CHARS,
      );
      if (!payload) return;

      const snapshot = JSON.stringify({
        kind: payload.kind,
        status: payload.status,
        passed: payload.passed,
        total: payload.total,
        details: payload.details,
      });

      if (!force && snapshot === lastResultSnapshot) return;

      lastResultSnapshot = snapshot;
      currentResult = payload;
      safeSend('DUCKY_RESULT_UPDATE', payload);

      // Automatically highlight runtime/compilation error lines inside Monaco.
      if (isSettledResult(payload.status) && payload.errorLine) {
        const note = payload.errorMessage
          ? payload.errorMessage.slice(0, 72)
          : `${payload.status} on line ${payload.errorLine}`;
        currentHighlight = { line: payload.errorLine, note };
        postToBridge('HIGHLIGHT_LINE', currentHighlight);
        safeSend('DUCKY_HIGHLIGHT_AUTO', currentHighlight);
      }

      if (isSettledResult(payload.status) && pendingRunWaiters.length > 0) {
        const waiters = pendingRunWaiters.splice(0, pendingRunWaiters.length);
        runInProgress = false;
        waiters.forEach(({ resolve }) => resolve(payload));
      }
    }

    function handleRouteChange() {
      const nextId = extractProblemSlug(window.location.href);
      if (nextId === currentProblemId) return;

      const canceledWaiters = pendingRunWaiters.splice(0, pendingRunWaiters.length);
      runInProgress = false;
      canceledWaiters.forEach(({ reject }) =>
        reject(new Error('Problem changed while running tests.')),
      );

      currentProblemId = nextId;
      currentResult = null;
      currentSuggestion = null;
      currentHighlight = null;
      lastProblemSnapshot = '';
      lastResultSnapshot = '';

      postToBridge('CLEAR_MARKS');
      postToBridge('REQUEST_CODE_SYNC');

      safeSend('DUCKY_PROBLEM_CHANGED', { problemId: nextId });
      setTimeout(() => {
        sendProblemUpdate(true);
        postToBridge('REQUEST_CODE_SYNC');
      }, 400);
    }

    function clickRunButton(): boolean {
      const exactSelectors = [
        '[data-e2e-locator="console-run-button"]',
        'button[data-cy="run-code-btn"]',
      ];

      for (const selector of exactSelectors) {
        const btn = document.querySelector(selector) as HTMLButtonElement | null;
        if (btn && isVisible(btn) && !btn.disabled) {
          btn.click();
          return true;
        }
      }

      const fallback = Array.from(document.querySelectorAll('button')).find(
        (btn) =>
          isVisible(btn) &&
          !btn.disabled &&
          /^Run$/i.test(btn.textContent?.trim() || ''),
      );

      if (fallback) {
        fallback.click();
        return true;
      }

      return false;
    }

    function triggerRunAndWait(): Promise<ResultInfo> {
      return new Promise((resolve, reject) => {
        if (runInProgress) {
          const sharedTimer = setTimeout(() => {
            pendingRunWaiters = pendingRunWaiters.filter((w) => w !== waiter);
            reject(new Error('Timed out waiting for LeetCode test results.'));
          }, RUN_TIMEOUT_MS);
          const waiter = {
            resolve: (res: ResultInfo) => {
              clearTimeout(sharedTimer);
              resolve(res);
            },
            reject: (err: Error) => {
              clearTimeout(sharedTimer);
              reject(err);
            },
          };
          pendingRunWaiters.push(waiter);
          return;
        }

        const clicked = clickRunButton();
        if (!clicked) {
          reject(new Error('Could not find the Run button on LeetCode.'));
          return;
        }

        runInProgress = true;
        // Clear lastResultSnapshot so even re-running identical code reports the fresh result.
        const previousResult = lastResultSnapshot;
        lastResultSnapshot = '';

        const waiter = {
          resolve: (res: ResultInfo) => {
            clearTimeout(timer);
            resolve(res);
          },
          reject: (err: Error) => {
            clearTimeout(timer);
            reject(err);
          },
        };

        const timer = setTimeout(() => {
          pendingRunWaiters = pendingRunWaiters.filter((w) => w !== waiter);
          runInProgress = false;
          if (currentResult && isSettledResult(currentResult.status)) {
            resolve(currentResult);
          } else {
            lastResultSnapshot = previousResult;
            reject(new Error('Timed out waiting for LeetCode test results.'));
          }
        }, RUN_TIMEOUT_MS);

        pendingRunWaiters.push(waiter);

        // Poll briefly during execution in case LeetCode updates the panel with
        // attributes that don't always trigger our debounced observer fast enough.
        const startedAt = Date.now();
        const poller = setInterval(() => {
          if (!runInProgress || Date.now() - startedAt > RUN_TIMEOUT_MS) {
            clearInterval(poller);
            return;
          }
          detectResult(false);
        }, 600);
      });
    }

    // Receive updates from the MAIN-world Monaco bridge (strictly validate untrusted page payloads).
    const onWindowMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const message = event.data;
      if (message?.source !== BRIDGE_SOURCE || typeof message.type !== 'string') return;

      switch (message.type) {
        case 'DUCKY_CODE_UPDATE': {
          const p = message.payload;
          if (!p || typeof p.code !== 'string') return;
          currentCode = {
            code: p.code.slice(0, 12_000),
            language: typeof p.language === 'string' ? p.language.slice(0, 40) : 'plaintext',
            lineCount: Number.isFinite(p.lineCount) ? Math.max(1, Number(p.lineCount)) : 1,
            cursorLine: Number.isFinite(p.cursorLine) ? Math.max(1, Number(p.cursorLine)) : 1,
            cursorColumn: Number.isFinite(p.cursorColumn) ? Math.max(1, Number(p.cursorColumn)) : 1,
            selectedCode: typeof p.selectedCode === 'string' ? p.selectedCode.slice(0, 1000) : '',
          };
          safeSend('DUCKY_CODE_UPDATE', currentCode);
          // Re-check language in case Monaco switched before the button text updated.
          sendProblemUpdate(false);
          break;
        }
        case 'DUCKY_SUGGESTION_ACCEPTED': {
          const p = message.payload;
          currentSuggestion = null;
          if (p && typeof p.code === 'string') {
            safeSend('DUCKY_SUGGESTION_ACCEPTED', {
              line: Number.isFinite(p.line) ? Number(p.line) : 1,
              code: p.code.slice(0, 500),
            });
          }
          break;
        }
        case 'DUCKY_SUGGESTION_DISMISSED': {
          currentSuggestion = null;
          safeSend('DUCKY_SUGGESTION_DISMISSED');
          break;
        }
        case 'DUCKY_MARKS_CLEARED': {
          currentSuggestion = null;
          currentHighlight = null;
          safeSend('DUCKY_MARKS_CLEARED');
          break;
        }
      }
    };

    // Handle commands from the Ducky side panel (initial sync & LiveKit RPCs).
    browser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      switch (message?.type) {
        case 'DUCKY_GET_SNAPSHOT': {
          handleRouteChange();
          const problem = detectProblem();
          currentProblem = problem;
          lastProblemSnapshot = JSON.stringify(problem);
          postToBridge('REQUEST_CODE_SYNC');
          detectResult(true);

          const snapshot: TabSnapshot = {
            problem,
            code: currentCode,
            result: currentResult,
            suggestion: currentSuggestion,
            highlight: currentHighlight,
          };
          sendResponse({ ok: true, snapshot });
          return false;
        }
        case 'DUCKY_SUGGEST_LINE': {
          const line = Number(message.payload?.line) || 1;
          const code =
            String(message.payload?.code ?? '')
              .replace(/^\n+|\n+$/g, '')
              .split('\n')[0] ?? '';
          currentSuggestion = { line, code };
          postToBridge('SUGGEST_LINE', currentSuggestion);
          sendResponse({ ok: true });
          return false;
        }
        case 'DUCKY_HIGHLIGHT_LINE': {
          const line = Number(message.payload?.line) || 1;
          const note = String(message.payload?.note ?? '');
          currentHighlight = { line, note };
          postToBridge('HIGHLIGHT_LINE', currentHighlight);
          sendResponse({ ok: true });
          return false;
        }
        case 'DUCKY_CLEAR_MARKS': {
          currentSuggestion = null;
          currentHighlight = null;
          postToBridge('CLEAR_MARKS');
          sendResponse({ ok: true });
          return false;
        }
        case 'DUCKY_ACCEPT_SUGGESTION': {
          postToBridge('ACCEPT_SUGGESTION');
          sendResponse({ ok: true });
          return false;
        }
        case 'DUCKY_DISMISS_SUGGESTION': {
          currentSuggestion = null;
          postToBridge('DISMISS_SUGGESTION');
          sendResponse({ ok: true });
          return false;
        }
        case 'DUCKY_RUN_TESTS': {
          triggerRunAndWait()
            .then((result) => sendResponse({ ok: true, result }))
            .catch((error) =>
              sendResponse({
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          return true; // keep channel open for async response
        }
        case 'DUCKY_OPEN_PROBLEM': {
          const slug = String(message.payload?.problemId ?? '')
            .trim()
            .replace(/^\/+|\/+$/g, '');
          if (!slug || !/^[a-z0-9-]+$/i.test(slug)) {
            sendResponse({ ok: false, error: `Invalid problem slug: ${slug}` });
            return false;
          }
          window.location.href = `https://leetcode.com/problems/${slug}/description/`;
          sendResponse({ ok: true, slug });
          return false;
        }
      }
      return false;
    });

    window.addEventListener('message', onWindowMessage);

    const observer = new MutationObserver(() => {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
      }

      debounceTimer = setTimeout(() => {
        handleRouteChange();
        sendProblemUpdate();
        detectResult();
      }, 450);
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    window.addEventListener('popstate', handleRouteChange);

    ctx.onInvalidated(() => {
      observer.disconnect();
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      window.removeEventListener('message', onWindowMessage);
      window.removeEventListener('popstate', handleRouteChange);
    });

    sendProblemUpdate(true);
    detectResult();
  },
});
