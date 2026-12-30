import { useCallback, useEffect, useRef, useState } from 'react';
import {
  loadHistory,
  recordResultInHistory,
  removeHistoryEntry,
  saveHistory,
  updateHistoryEntry,
  upsertProblemVisit,
} from '../../utils/history';
import {
  type CodeInfo,
  type HighlightInfo,
  type HistoryEntry,
  type MentorMode,
  type ProblemInfo,
  type ResultInfo,
  type SuggestionInfo,
  type TabSnapshot,
  isLeetCodeProblemUrl,
  isSettledResult,
} from '../../utils/types';
import { HistoryView } from './components/HistoryView';
import { ResultCard } from './components/ResultCard';
import { VoiceMentorCard } from './components/VoiceMentorCard';
import {
  compactResultPayload,
  useLiveKitMentor,
} from './hooks/useLiveKitMentor';
import './style.css';

type PanelTab = 'mentor' | 'history';

const DEFAULT_TOKEN_ENDPOINT = 'http://localhost:3001/api/token';
const WEB_TOKEN_ENDPOINT = 'http://localhost:3000/api/token';
const TOKEN_STORAGE_KEY = 'ducky.tokenEndpoint';
const AUTH_STORAGE_KEY = 'ducky.authToken';
const MODE_STORAGE_KEY = 'ducky.mentorMode';

function readStorage(key: string, fallback = ''): string {
  try {
    return localStorage.getItem(key)?.trim() || fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore private mode / quota errors.
  }
}

function App() {
  const [panelTab, setPanelTab] = useState<PanelTab>('mentor');
  const [hasLeetCodeTab, setHasLeetCodeTab] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [showCodePreview, setShowCodePreview] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const [problem, setProblem] = useState<ProblemInfo | null>(null);
  const [code, setCode] = useState<CodeInfo | null>(null);
  const [result, setResult] = useState<ResultInfo | null>(null);
  const [suggestion, setSuggestion] = useState<SuggestionInfo | null>(null);
  const [highlight, setHighlight] = useState<HighlightInfo | null>(null);
  const [isRunningTests, setIsRunningTests] = useState(false);

  const [mentorMode, setMentorMode] = useState<MentorMode>(() => {
    const saved = readStorage(MODE_STORAGE_KEY, 'mentor');
    return saved === 'interview' || saved === 'explain' ? saved : 'mentor';
  });
  const [tokenEndpoint, setTokenEndpoint] = useState(() =>
    readStorage(TOKEN_STORAGE_KEY, DEFAULT_TOKEN_ENDPOINT),
  );
  const [authToken, setAuthToken] = useState(() =>
    readStorage(AUTH_STORAGE_KEY, ''),
  );
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());

  const activeTabIdRef = useRef<number | null>(null);
  const latestProblemRef = useRef<ProblemInfo | null>(null);
  latestProblemRef.current = problem;

  const updateHistory = useCallback(
    (updater: (prev: HistoryEntry[]) => HistoryEntry[]) => {
      setHistory((prev) => {
        const next = updater(prev);
        saveHistory(next);
        return next;
      });
    },
    [],
  );

  const sendToActiveTab = useCallback(
    async (type: string, payload?: unknown) => {
      let tabId = activeTabIdRef.current;
      if (tabId === null) {
        const [activeTab] = await browser.tabs.query({
          active: true,
          currentWindow: true,
        });
        tabId = activeTab?.id ?? null;
        activeTabIdRef.current = tabId;
      }
      if (tabId === null) {
        throw new Error('No active browser tab.');
      }
      return browser.tabs.sendMessage(tabId, { type, payload });
    },
    [],
  );

  const mentor = useLiveKitMentor({
    tokenEndpoint,
    authToken,
    mentorMode,
    problem,
    code,
    result,
    sendToActiveTab,
    onSuggestion: setSuggestion,
    onHighlight: setHighlight,
    onResult: (nextResult) => {
      setResult(nextResult);
      if (latestProblemRef.current && isSettledResult(nextResult.status)) {
        updateHistory((prev) =>
          recordResultInHistory(prev, latestProblemRef.current!, nextResult),
        );
      }
    },
    onRunningTests: setIsRunningTests,
  });

  const syncActiveTab = useCallback(async () => {
    try {
      const [activeTab] = await browser.tabs.query({
        active: true,
        currentWindow: true,
      });
      const tabId = activeTab?.id ?? null;
      activeTabIdRef.current = tabId;

      if (!tabId || !isLeetCodeProblemUrl(activeTab?.url)) {
        setHasLeetCodeTab(false);
        setNeedsRefresh(false);
        return;
      }

      setHasLeetCodeTab(true);
      const response = (await browser.tabs.sendMessage(tabId, {
        type: 'DUCKY_GET_SNAPSHOT',
      })) as { ok?: boolean; snapshot?: TabSnapshot } | undefined;

      if (response?.ok && response.snapshot) {
        const snap = response.snapshot;
        setNeedsRefresh(false);
        setProblem(snap.problem);
        setCode(snap.code);
        setResult(snap.result);
        setSuggestion(snap.suggestion);
        setHighlight(snap.highlight);
        if (snap.problem) {
          updateHistory((prev) => upsertProblemVisit(prev, snap.problem!));
        }
      }
    } catch {
      setNeedsRefresh(true);
    }
  }, [updateHistory]);

  // Initial sync + track active tab switches and reloads.
  useEffect(() => {
    void syncActiveTab();

    const handleActivated = () => {
      void syncActiveTab();
    };
    const handleUpdated = (
      tabId: number,
      changeInfo: { status?: string; url?: string },
    ) => {
      if (tabId !== activeTabIdRef.current) return;
      if (changeInfo.url || changeInfo.status === 'complete') {
        void syncActiveTab();
      }
    };

    browser.tabs.onActivated.addListener(handleActivated);
    browser.tabs.onUpdated.addListener(handleUpdated);
    return () => {
      browser.tabs.onActivated.removeListener(handleActivated);
      browser.tabs.onUpdated.removeListener(handleUpdated);
    };
  }, [syncActiveTab]);

  // Receive live LeetCode updates from the active tab's content script.
  useEffect(() => {
    const handleMessage = (
      message: { type?: string; payload?: unknown },
      sender: { id?: string; tab?: { id?: number } },
    ) => {
      if (sender.id && sender.id !== browser.runtime.id) {
        return;
      }
      if (
        sender.tab?.id !== undefined &&
        activeTabIdRef.current !== null &&
        sender.tab.id !== activeTabIdRef.current
      ) {
        return;
      }

      if (sender.tab?.id !== undefined) {
        setHasLeetCodeTab(true);
        setNeedsRefresh(false);
      }

      switch (message.type) {
        case 'DUCKY_PROBLEM_UPDATE':
          if (message.payload) {
            const nextProblem = message.payload as ProblemInfo;
            const prevId = latestProblemRef.current?.problemId;
            if (
              prevId &&
              nextProblem.problemId &&
              nextProblem.problemId !== 'unknown' &&
              prevId !== nextProblem.problemId
            ) {
              setResult(null);
              setSuggestion(null);
              setHighlight(null);
            }
            setProblem(nextProblem);
            updateHistory((prev) => upsertProblemVisit(prev, nextProblem));
          }
          break;
        case 'DUCKY_PROBLEM_CHANGED': {
          const payload = message.payload as { problemId?: string } | undefined;
          setResult(null);
          setSuggestion(null);
          setHighlight(null);
          if (payload?.problemId) {
            mentor.sendEvent({
              type: 'problem_opened',
              problemId: payload.problemId,
            });
          }
          break;
        }
        case 'DUCKY_CODE_UPDATE':
          if (message.payload) {
            setCode(message.payload as CodeInfo);
          }
          break;
        case 'DUCKY_RESULT_UPDATE':
          if (message.payload) {
            const nextResult = message.payload as ResultInfo;
            setResult(nextResult);
            if (isSettledResult(nextResult.status)) {
              if (latestProblemRef.current) {
                updateHistory((prev) =>
                  recordResultInHistory(
                    prev,
                    latestProblemRef.current!,
                    nextResult,
                  ),
                );
              }
              if (!mentor.rpcRunInFlightRef.current) {
                mentor.sendEvent({
                  type: 'tests_run',
                  problemId: latestProblemRef.current?.problemId || 'unknown',
                  run: compactResultPayload(nextResult),
                });
              }
            }
          }
          break;
        case 'DUCKY_HIGHLIGHT_AUTO':
          if (message.payload) {
            setHighlight(message.payload as HighlightInfo);
          }
          break;
        case 'DUCKY_SUGGESTION_ACCEPTED': {
          const accepted = message.payload as SuggestionInfo | undefined;
          setSuggestion(null);
          if (accepted?.code) {
            mentor.sendEvent({
              type: 'suggestion_accepted',
              code: accepted.code,
            });
          }
          break;
        }
        case 'DUCKY_SUGGESTION_DISMISSED':
          setSuggestion(null);
          break;
        case 'DUCKY_MARKS_CLEARED':
          setSuggestion(null);
          setHighlight(null);
          break;
      }
    };

    browser.runtime.onMessage.addListener(handleMessage);
    return () => {
      browser.runtime.onMessage.removeListener(handleMessage);
    };
  }, [mentor.rpcRunInFlightRef, mentor.sendEvent, updateHistory]);

  const handleModeChange = (mode: MentorMode) => {
    setMentorMode(mode);
    writeStorage(MODE_STORAGE_KEY, mode);
  };

  const handleTokenEndpointChange = (value: string) => {
    setTokenEndpoint(value);
    writeStorage(TOKEN_STORAGE_KEY, value.trim());
  };

  const handleAuthTokenChange = (value: string) => {
    setAuthToken(value);
    writeStorage(AUTH_STORAGE_KEY, value.trim());
  };

  const handleRunClick = async () => {
    if (!hasLeetCodeTab || isRunningTests) return;
    setIsRunningTests(true);
    try {
      const response = (await sendToActiveTab('DUCKY_RUN_TESTS')) as {
        ok?: boolean;
        result?: ResultInfo;
      };
      if (response?.ok && response.result) {
        setResult(response.result);
      }
    } catch (error) {
      console.warn('[Ducky] Manual run failed:', error);
    } finally {
      setIsRunningTests(false);
    }
  };

  const handleHighlightLine = async (line: number, note: string) => {
    const next: HighlightInfo = { line, note };
    setHighlight(next);
    try {
      await sendToActiveTab('DUCKY_HIGHLIGHT_LINE', next);
    } catch {
      // Tab may have closed.
    }
  };

  const handleAcceptSuggestion = async () => {
    try {
      await sendToActiveTab('DUCKY_ACCEPT_SUGGESTION');
      setSuggestion(null);
    } catch (error) {
      console.warn('[Ducky] Accept suggestion failed:', error);
    }
  };

  const handleDismissSuggestion = async () => {
    try {
      await sendToActiveTab('DUCKY_DISMISS_SUGGESTION');
      setSuggestion(null);
    } catch (error) {
      console.warn('[Ducky] Dismiss suggestion failed:', error);
    }
  };

  const handleClearHighlight = async () => {
    try {
      await sendToActiveTab('DUCKY_CLEAR_MARKS');
    } catch {
      // Ignore tab errors.
    }
    setHighlight(null);
  };

  const handleOpenHistoryProblem = async (slug: string) => {
    const url = `https://leetcode.com/problems/${slug}/description/`;
    try {
      if (activeTabIdRef.current !== null) {
        await browser.tabs.update(activeTabIdRef.current, { url });
      } else {
        await browser.tabs.create({ url });
      }
      setPanelTab('mentor');
    } catch {
      await browser.tabs.create({ url });
    }
  };

  const headerStatus =
    mentor.voiceStatus === 'reconnecting'
      ? 'Reconnecting'
      : mentor.voiceStatus === 'connected'
        ? mentor.agentPresent
          ? 'Live'
          : 'Joining'
        : hasLeetCodeTab && !needsRefresh
          ? 'Ready'
          : 'Idle';

  const displayLanguage =
    problem?.language && problem.language !== 'Unknown'
      ? problem.language
      : code?.language;

  return (
    <main className="ducky">
      <header className="header">
        <div className="brand">
          <div className="duck-icon">🦆</div>
          <div>
            <h1>Ducky</h1>
            <p>LeetCode Edition</p>
          </div>
        </div>

        <span className="status">
          <span
            className={`status-dot ${
              mentor.voiceStatus === 'connected' && mentor.agentPresent
                ? 'dot-live'
                : hasLeetCodeTab && !needsRefresh
                  ? 'dot-ready'
                  : ''
            }`}
          />
          {headerStatus}
        </span>
      </header>

      <nav className="panel-tabs" aria-label="Panel sections">
        <button
          type="button"
          className={`panel-tab ${panelTab === 'mentor' ? 'active' : ''}`}
          onClick={() => setPanelTab('mentor')}
        >
          Mentor
        </button>
        <button
          type="button"
          className={`panel-tab ${panelTab === 'history' ? 'active' : ''}`}
          onClick={() => setPanelTab('history')}
        >
          History ({history.length})
        </button>
      </nav>

      {panelTab === 'history' ? (
        <HistoryView
          entries={history}
          onUpdate={(problemId, patch) =>
            updateHistory((prev) => updateHistoryEntry(prev, problemId, patch))
          }
          onRemove={(problemId) =>
            updateHistory((prev) => removeHistoryEntry(prev, problemId))
          }
          onClearAll={() => updateHistory(() => [])}
          onOpenProblem={(slug) => void handleOpenHistoryProblem(slug)}
        />
      ) : (
        <>
          <section className="problem-card">
            <span className="section-label">CURRENT PROBLEM</span>

            {problem ? (
              <>
                <h3>{problem.title}</h3>
                <div className="problem-meta">
                  <span
                    className={`difficulty-pill difficulty-${problem.difficulty.toLowerCase()}`}
                  >
                    {problem.difficulty}
                  </span>
                  {displayLanguage && (
                    <span className="meta-pill">{displayLanguage}</span>
                  )}
                  {code && (
                    <span className="meta-pill">
                      Ln {code.cursorLine || 1}, Col {code.cursorColumn || 1} ·{' '}
                      {code.lineCount}L
                    </span>
                  )}
                  {problem.statement && (
                    <span className="meta-pill meta-ok">Synced</span>
                  )}
                </div>
              </>
            ) : needsRefresh ? (
              <>
                <h3>Refresh LeetCode tab</h3>
                <p>
                  Reload this tab once so Ducky can attach to the editor.
                </p>
              </>
            ) : (
              <>
                <h3>Waiting for LeetCode...</h3>
                <p>Open a problem on leetcode.com/problems/ to get started.</p>
              </>
            )}
          </section>

          {(suggestion || highlight) && (
            <section className="hint-card">
              {highlight && (
                <div className="hint-block">
                  <div className="hint-heading">
                    <span className="section-label">
                      HIGHLIGHT · LINE {highlight.line}
                    </span>
                    <button
                      type="button"
                      className="mini-link"
                      onClick={() => void handleClearHighlight()}
                    >
                      Clear
                    </button>
                  </div>
                  <p className="hint-note">
                    🦆 {highlight.note || 'Check this line.'}
                  </p>
                </div>
              )}

              {suggestion && (
                <div className="hint-block">
                  <div className="hint-heading">
                    <span className="section-label">
                      SUGGESTION · LINE {suggestion.line}
                    </span>
                  </div>
                  <pre className="suggestion-code">
                    <code>{suggestion.code}</code>
                  </pre>
                  <div className="hint-actions">
                    <button
                      type="button"
                      className="action-button action-primary"
                      onClick={() => void handleAcceptSuggestion()}
                    >
                      Accept (Tab)
                    </button>
                    <button
                      type="button"
                      className="action-button"
                      onClick={() => void handleDismissSuggestion()}
                    >
                      Dismiss (Esc)
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          <VoiceMentorCard
            voiceStatus={mentor.voiceStatus}
            voiceError={mentor.voiceError}
            isBusy={mentor.isBusy}
            isMuted={mentor.isMuted}
            agentPresent={mentor.agentPresent}
            agentSpeaking={mentor.agentSpeaking}
            userSpeaking={mentor.userSpeaking}
            audioLevel={mentor.audioLevel}
            transcript={mentor.transcript}
            serverHealth={mentor.serverHealth}
            mentorMode={mentorMode}
            audioContainerRef={mentor.audioContainerRef}
            onModeChange={handleModeChange}
            onConnect={() => void mentor.connect()}
            onDisconnect={() => void mentor.disconnect()}
            onToggleMute={() => void mentor.toggleMute()}
            onQuickAction={mentor.sendQuickAction}
            onSendChat={mentor.sendChatMessage}
            onCheckHealth={() => void mentor.checkServerHealth()}
          />

          <ResultCard
            result={result}
            canRun={hasLeetCodeTab && !needsRefresh}
            isRunning={isRunningTests}
            onRun={() => void handleRunClick()}
            onHighlightLine={(line, note) =>
              void handleHighlightLine(line, note)
            }
          />

          <section className="code-card">
            <button
              type="button"
              className="collapse-header"
              onClick={() => setShowCodePreview((prev) => !prev)}
            >
              <span className="collapse-title">
                Live Code {code ? `(${code.lineCount} lines)` : ''}
              </span>
              <span className="collapse-meta">
                {code ? (
                  <span className="sync-indicator">● Synced</span>
                ) : (
                  <span className="muted-text">Waiting</span>
                )}
                <span className="chevron">{showCodePreview ? '▾' : '▸'}</span>
              </span>
            </button>

            {showCodePreview &&
              (code ? (
                <pre className="code-preview">
                  <code>{code.code || '# Start writing your solution...'}</code>
                </pre>
              ) : (
                <p className="code-empty">Waiting for your editor code...</p>
              ))}
          </section>
        </>
      )}

      <footer className="footer">
        <span>Ducky · Think better. Code smarter.</span>
        <button
          type="button"
          className="mini-link"
          onClick={() => setShowSettings((prev) => !prev)}
        >
          {showSettings ? 'Hide settings' : 'Settings'}
        </button>
      </footer>

      {showSettings && (
        <section className="settings-card">
          <label className="settings-label" htmlFor="token-endpoint">
            Token endpoint URL
          </label>
          <input
            id="token-endpoint"
            className="settings-input"
            type="url"
            value={tokenEndpoint}
            onChange={(e) => handleTokenEndpointChange(e.target.value)}
            placeholder={DEFAULT_TOKEN_ENDPOINT}
          />
          <div className="endpoint-presets">
            <button
              type="button"
              className="mini-link"
              onClick={() => handleTokenEndpointChange(DEFAULT_TOKEN_ENDPOINT)}
            >
              Use standalone (:3001)
            </button>
            <button
              type="button"
              className="mini-link"
              onClick={() => handleTokenEndpointChange(WEB_TOKEN_ENDPOINT)}
            >
              Use web app (:3000)
            </button>
          </div>

          <label className="settings-label notes-label" htmlFor="auth-token">
            Bearer token (optional, for deployed server)
          </label>
          <input
            id="auth-token"
            className="settings-input"
            type="password"
            value={authToken}
            onChange={(e) => handleAuthTokenChange(e.target.value)}
            placeholder="Matches DUCKY_TOKEN_SECRET"
          />
        </section>
      )}
    </main>
  );
}

export default App;
