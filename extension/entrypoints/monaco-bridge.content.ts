interface Suggestion {
  line: number;
  code: string;
}

interface Highlight {
  line: number;
  note: string;
}

const STYLE_ID = 'ducky-monaco-styles';
const CONTENT_SOURCE = 'ducky-content-script';
const BRIDGE_SOURCE = 'ducky-monaco-bridge';

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .ducky-ghost-line {
      background: rgba(129, 140, 248, 0.12);
    }
    .ducky-ghost-text {
      color: rgba(165, 180, 252, 0.72) !important;
      font-style: italic;
      opacity: 0.9;
    }
    .ducky-ghost-zone {
      display: flex;
      align-items: center;
      background: rgba(129, 140, 248, 0.12);
      border-left: 2px solid rgba(129, 140, 248, 0.85);
      color: rgba(199, 210, 254, 0.8);
      font-family: var(--monaco-monospace-font, Consolas, 'Courier New', monospace);
      font-style: italic;
      padding-left: 4px;
      white-space: pre;
      pointer-events: none;
    }
    .ducky-ghost-hint {
      color: rgba(165, 180, 252, 0.65);
      font-style: normal;
      font-size: 0.85em;
    }
    .ducky-highlight-line {
      background: rgba(245, 158, 11, 0.16) !important;
      border-left: 3px solid rgba(245, 158, 11, 0.9);
    }
    .ducky-highlight-glyph {
      background: rgba(245, 158, 11, 0.9);
      border-radius: 50%;
      margin-left: 4px;
      width: 6px !important;
      height: 6px !important;
      margin-top: 6px;
    }
    .ducky-highlight-note {
      color: rgba(251, 191, 36, 0.92) !important;
      font-style: italic;
      opacity: 0.95;
    }
  `;
  document.head.appendChild(style);
}

function getIndentUnit(editor: any): string {
  try {
    const model = editor.getModel();
    const opts = model?.getOptions?.();
    if (opts?.insertSpaces && opts?.tabSize) {
      return ' '.repeat(opts.tabSize);
    }
    if (opts?.insertSpaces === false) {
      return '\t';
    }
  } catch {
    // Fall through to default spaces.
  }
  return '    ';
}

function placeSuggestion(source: string, suggestion: Suggestion, indentUnit: string) {
  const lines = source.split('\n');
  const idx = Math.min(Math.max(Math.round(suggestion.line), 1), Math.max(lines.length, 1)) - 1;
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

export default defineContentScript({
  matches: ['https://leetcode.com/problems/*'],
  world: 'MAIN',

  main() {
    console.log('[Ducky Bridge] Main-world script active');
    ensureStyles();

    let activeEditor: any = null;
    let activeModel: any = null;
    let disposables: Array<{ dispose: () => void }> = [];
    let decorations: string[] = [];
    let zoneId: string | null = null;
    let hasSuggestionKey: { set: (value: boolean) => void } | null = null;
    let currentSuggestion: Suggestion | null = null;
    let currentHighlight: Highlight | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let lastCodeSnapshot = '';

    function post(type: string, payload?: unknown) {
      window.postMessage(
        {
          source: BRIDGE_SOURCE,
          type,
          payload,
        },
        window.location.origin,
      );
    }

    function publishCode(force = false) {
      if (!activeEditor) return;
      const model = activeEditor.getModel?.();
      if (!model) return;

      const cursorLine = activeEditor.getPosition?.()?.lineNumber ?? 1;
      const payload = {
        code: model.getValue(),
        language: model.getLanguageId(),
        lineCount: model.getLineCount(),
        cursorLine,
      };

      const snapshot = JSON.stringify(payload);
      if (!force && snapshot === lastCodeSnapshot) return;
      lastCodeSnapshot = snapshot;

      post('DUCKY_CODE_UPDATE', payload);
    }

    function schedulePublish(delay = 250) {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => publishCode(false), delay);
    }

    function renderMarks() {
      if (!activeEditor) return;
      const monaco = (window as any).monaco;
      const model = activeEditor.getModel?.();
      if (!monaco || !model) return;

      const nextDecorations: any[] = [];

      activeEditor.changeViewZones((acc: any) => {
        if (zoneId) {
          acc.removeZone(zoneId);
          zoneId = null;
        }
      });

      if (currentSuggestion) {
        const source = model.getValue();
        const { lineNumber, replaceBlank, text } = placeSuggestion(
          source,
          currentSuggestion,
          getIndentUnit(activeEditor),
        );

        if (replaceBlank) {
          const endCol = model.getLineMaxColumn(lineNumber) ?? 1;
          const leadingSpaces = text.length - text.trimStart().length;
          const ghost = text.slice(Math.min(endCol - 1, leadingSpaces));

          nextDecorations.push({
            range: new monaco.Range(lineNumber, 1, lineNumber, endCol),
            options: { isWholeLine: true, className: 'ducky-ghost-line' },
          });
          nextDecorations.push({
            range: new monaco.Range(lineNumber, endCol, lineNumber, endCol),
            options: {
              after: {
                content: `${ghost}   ⇥ Tab · Esc`,
                inlineClassName: 'ducky-ghost-text',
              },
              showIfCollapsed: true,
            },
          });
        } else {
          const node = document.createElement('div');
          node.className = 'ducky-ghost-zone';
          const lineHeight = activeEditor.getOption?.(monaco.editor.EditorOption.lineHeight) ?? 20;
          node.style.lineHeight = `${lineHeight}px`;
          node.textContent = text;

          const hint = document.createElement('span');
          hint.className = 'ducky-ghost-hint';
          hint.textContent = '   ⇥ Tab to insert · Esc to dismiss';
          node.appendChild(hint);

          activeEditor.changeViewZones((acc: any) => {
            zoneId = acc.addZone({
              afterLineNumber: lineNumber,
              heightInLines: 1,
              domNode: node,
            });
          });
        }

        activeEditor.revealLineInCenterIfOutsideViewport?.(lineNumber);
      }

      if (currentHighlight) {
        const maxLines = model.getLineCount?.() ?? 1;
        const line = Math.min(Math.max(Math.round(currentHighlight.line), 1), maxLines);
        const endCol = model.getLineMaxColumn(line) ?? 1;
        const note = currentHighlight.note?.trim();

        nextDecorations.push({
          range: new monaco.Range(line, 1, line, endCol),
          options: {
            isWholeLine: true,
            className: 'ducky-highlight-line',
            glyphMarginClassName: 'ducky-highlight-glyph',
            hoverMessage: note ? { value: `🦆 ${note}` } : undefined,
            after: note
              ? {
                  content: `   🦆 ${note}`,
                  inlineClassName: 'ducky-highlight-note',
                }
              : undefined,
          },
        });

        activeEditor.revealLineInCenterIfOutsideViewport?.(line);
      }

      decorations = activeEditor.deltaDecorations(decorations, nextDecorations);
      hasSuggestionKey?.set(Boolean(currentSuggestion));
    }

    function clearMarks(notify = true) {
      currentSuggestion = null;
      currentHighlight = null;
      renderMarks();
      if (notify) {
        post('DUCKY_MARKS_CLEARED');
      }
    }

    function dismissSuggestion() {
      if (!currentSuggestion) return;
      currentSuggestion = null;
      renderMarks();
      post('DUCKY_SUGGESTION_DISMISSED');
    }

    function acceptSuggestion() {
      if (!activeEditor || !currentSuggestion) return;
      const monaco = (window as any).monaco;
      const model = activeEditor.getModel?.();
      if (!monaco || !model) return;

      const accepted = currentSuggestion;
      const { lineNumber, replaceBlank, text } = placeSuggestion(
        model.getValue(),
        accepted,
        getIndentUnit(activeEditor),
      );

      const lineEndCol = model.getLineMaxColumn(lineNumber);
      const edit = replaceBlank
        ? {
            range: new monaco.Range(lineNumber, 1, lineNumber, lineEndCol),
            text,
            forceMoveMarkers: true,
          }
        : {
            range: new monaco.Range(lineNumber, lineEndCol, lineNumber, lineEndCol),
            text: `\n${text}`,
            forceMoveMarkers: true,
          };

      currentSuggestion = null;
      activeEditor.executeEdits('ducky', [edit]);
      activeEditor.pushUndoStop?.();

      const targetLine = replaceBlank ? lineNumber : lineNumber + 1;
      const targetCol = model.getLineMaxColumn(targetLine);
      activeEditor.setPosition?.({ lineNumber: targetLine, column: targetCol });
      activeEditor.focus?.();

      renderMarks();
      publishCode(true);
      post('DUCKY_SUGGESTION_ACCEPTED', accepted);
    }

    function pickBestEditor(editors: any[]) {
      const scored = editors
        .map((editor) => {
          const model = editor?.getModel?.();
          if (!model) return null;
          const lang = String(model.getLanguageId?.() ?? 'plaintext');
          const value = String(model.getValue?.() ?? '');
          let domVisible = false;
          try {
            const rect = editor.getDomNode?.()?.getBoundingClientRect?.();
            domVisible = Boolean(rect && rect.width > 0 && rect.height > 0);
          } catch {
            domVisible = false;
          }

          let score = 0;
          if (lang !== 'plaintext') score += 100;
          if (domVisible) score += 40;
          if (value.trim().length > 0) score += 20;
          if (editor.hasTextFocus?.()) score += 10;
          return { editor, model, score };
        })
        .filter((item): item is { editor: any; model: any; score: number } => Boolean(item))
        .sort((a, b) => b.score - a.score);

      return scored[0] ?? null;
    }

    function detachListeners() {
      if (activeEditor) {
        try {
          activeEditor.changeViewZones((acc: any) => {
            if (zoneId) {
              acc.removeZone(zoneId);
              zoneId = null;
            }
          });
          decorations = activeEditor.deltaDecorations(decorations, []);
        } catch {
          // Previous editor may already be disposed during SPA navigation.
        }
      }
      decorations = [];
      zoneId = null;
      disposables.forEach((d) => {
        try {
          d.dispose();
        } catch {
          // Ignore dispose errors on torn-down Monaco instances.
        }
      });
      disposables = [];
      hasSuggestionKey = null;
    }

    function connectToMonaco() {
      const monaco = (window as any).monaco;
      const editors: any[] = monaco?.editor?.getEditors?.() ?? [];
      const best = pickBestEditor(editors);

      if (!best) return false;

      const { editor, model } = best;

      // Reattach if Monaco swapped the editor instance OR its underlying model
      // (for example, on SPA problem switch or language dropdown change).
      if (activeEditor === editor && activeModel === model) {
        return true;
      }

      detachListeners();
      activeEditor = editor;
      activeModel = model;
      lastCodeSnapshot = '';
      currentSuggestion = null;
      currentHighlight = null;

      hasSuggestionKey = editor.createContextKey?.('duckyHasSuggestion', false) ?? null;

      if (editor.addCommand && monaco.KeyCode) {
        const tabCmd = editor.addCommand(
          monaco.KeyCode.Tab,
          () => acceptSuggestion(),
          'duckyHasSuggestion',
        );
        const escCmd = editor.addCommand(
          monaco.KeyCode.Escape,
          () => dismissSuggestion(),
          'duckyHasSuggestion',
        );
        if (tabCmd?.dispose) disposables.push(tabCmd);
        if (escCmd?.dispose) disposables.push(escCmd);
      }

      const contentSub = editor.onDidChangeModelContent?.(() => {
        if (currentHighlight) {
          currentHighlight = null;
          renderMarks();
        }
        schedulePublish(250);
      });
      if (contentSub) disposables.push(contentSub);

      const cursorSub = editor.onDidChangeCursorPosition?.(() => {
        schedulePublish(200);
      });
      if (cursorSub) disposables.push(cursorSub);

      const modelSub = editor.onDidChangeModel?.(() => {
        connectToMonaco();
        publishCode(true);
      });
      if (modelSub) disposables.push(modelSub);

      const langSub = editor.onDidChangeModelLanguage?.(() => {
        publishCode(true);
      });
      if (langSub) disposables.push(langSub);

      publishCode(true);
      console.log('[Ducky Bridge] Connected to editor:', {
        language: model.getLanguageId(),
        lines: model.getLineCount(),
      });

      return true;
    }

    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const message = event.data;
      if (message?.source !== CONTENT_SOURCE) return;

      switch (message.type) {
        case 'REQUEST_CODE_SYNC':
          connectToMonaco();
          publishCode(true);
          break;
        case 'SUGGEST_LINE': {
          const line = Number(message.payload?.line) || 1;
          const code =
            String(message.payload?.code ?? '')
              .replace(/^\n+|\n+$/g, '')
              .split('\n')[0] ?? '';
          if (!code.trim()) return;
          connectToMonaco();
          currentSuggestion = { line, code };
          renderMarks();
          break;
        }
        case 'HIGHLIGHT_LINE': {
          const line = Number(message.payload?.line) || 1;
          const note = String(message.payload?.note ?? '');
          connectToMonaco();
          currentHighlight = { line, note };
          renderMarks();
          break;
        }
        case 'CLEAR_MARKS':
          clearMarks(true);
          break;
        case 'ACCEPT_SUGGESTION':
          acceptSuggestion();
          break;
        case 'DISMISS_SUGGESTION':
          dismissSuggestion();
          break;
      }
    });

    // Keep polling lightly so SPA navigation, language switches, or rebuilt
    // Monaco editors always reconnect automatically.
    connectToMonaco();
    setInterval(connectToMonaco, 1200);
  },
});
