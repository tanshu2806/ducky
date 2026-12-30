import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConnectionState,
  ParticipantKind,
  type RemoteTrack,
  Room,
  RoomEvent,
  RpcError,
  Track,
  type TranscriptionSegment,
} from 'livekit-client';
import {
  type CodeInfo,
  type HighlightInfo,
  type ProblemInfo,
  type ResultInfo,
  type SuggestionInfo,
  type TabSnapshot,
  isLeetCodeProblemUrl,
  isSettledResult,
} from '../../utils/types';
import './style.css';

type VoiceStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

interface TranscriptEntry {
  id: string;
  speaker: 'you' | 'ducky';
  text: string;
  final: boolean;
}

const DEFAULT_TOKEN_ENDPOINT = 'http://localhost:3000/api/token';
const TOKEN_STORAGE_KEY = 'ducky.tokenEndpoint';
const AGENT_NAME = 'ducky';
const TOPIC_EDITOR = 'ducky.editor';
const TOPIC_EVENT = 'ducky.event';
const MAX_CODE_CHARS = 8000;
const MAX_STATEMENT_CHARS = 4000;
const MAX_TRANSCRIPT_ITEMS = 6;

function loadTokenEndpoint(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY)?.trim() || DEFAULT_TOKEN_ENDPOINT;
  } catch {
    return DEFAULT_TOKEN_ENDPOINT;
  }
}

function compactLeetCodeRun(result: ResultInfo | null) {
  if (!result) return null;
  return {
    kind: result.kind,
    status: result.status,
    passed: result.passed,
    total: result.total,
    details: result.details,
  };
}

function App() {
  const [hasLeetCodeTab, setHasLeetCodeTab] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [problem, setProblem] = useState<ProblemInfo | null>(null);
  const [code, setCode] = useState<CodeInfo | null>(null);
  const [result, setResult] = useState<ResultInfo | null>(null);
  const [suggestion, setSuggestion] = useState<SuggestionInfo | null>(null);
  const [highlight, setHighlight] = useState<HighlightInfo | null>(null);
  const [isRunningTests, setIsRunningTests] = useState(false);

  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>('disconnected');
  const [voiceError, setVoiceError] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [agentPresent, setAgentPresent] = useState(false);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);

  const [showSettings, setShowSettings] = useState(false);
  const [tokenEndpoint, setTokenEndpoint] = useState(loadTokenEndpoint);

  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const activeTabIdRef = useRef<number | null>(null);
  const rpcRunInFlightRef = useRef(false);
  const latestStateRef = useRef({ problem, code, result });
  latestStateRef.current = { problem, code, result };

  const sendToActiveTab = useCallback(async (type: string, payload?: unknown) => {
    let tabId = activeTabIdRef.current;
    if (tabId === null) {
      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
      tabId = activeTab?.id ?? null;
      activeTabIdRef.current = tabId;
    }
    if (tabId === null) {
      throw new Error('No active browser tab.');
    }
    return browser.tabs.sendMessage(tabId, { type, payload });
  }, []);

  const syncActiveTab = useCallback(async () => {
    try {
      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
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
      }
    } catch {
      // Content script is not injected yet (e.g. tab existed before extension load).
      setNeedsRefresh(true);
    }
  }, []);

  const sendEditorSnapshot = useCallback((room: Room | null) => {
    if (!room || room.state !== ConnectionState.Connected) return;
    const { problem: p, code: c, result: r } = latestStateRef.current;

    const snapshot = {
      source: 'leetcode',
      problemId: p?.problemId || 'unknown',
      title: p?.title || 'Unknown problem',
      difficulty: p?.difficulty || 'Unknown',
      language:
        p?.language && p.language !== 'Unknown'
          ? p.language
          : c?.language || 'Unknown',
      url: p?.url || '',
      statement: (p?.statement || '').slice(0, MAX_STATEMENT_CHARS),
      code: (c?.code || '').slice(0, MAX_CODE_CHARS),
      cursorLine: c?.cursorLine || 1,
      lastRun: r && isSettledResult(r.status) ? compactLeetCodeRun(r) : null,
    };

    void room.localParticipant
      .sendText(JSON.stringify(snapshot), { topic: TOPIC_EDITOR })
      .catch((error) => {
        console.warn('[Ducky] Failed to send editor snapshot:', error);
      });
  }, []);

  const sendDuckyEvent = useCallback((event: Record<string, unknown>) => {
    const room = roomRef.current;
    if (!room || room.state !== ConnectionState.Connected) return;

    void room.localParticipant
      .sendText(JSON.stringify(event), { topic: TOPIC_EVENT })
      .catch((error) => {
        console.warn('[Ducky] Failed to send event:', error);
      });
  }, []);

  const registerRoomRpcHandlers = useCallback(
    (room: Room) => {
      const parse = (payload: string) => {
        try {
          return JSON.parse(payload || '{}');
        } catch {
          throw new RpcError(1600, 'Invalid JSON payload');
        }
      };

      const methods: Record<string, (payload: string) => Promise<string>> = {
        'ducky.suggestLine': async (payload) => {
          const { line, code: suggestedCode } = parse(payload);
          if (typeof suggestedCode !== 'string' || !suggestedCode.trim()) {
            throw new RpcError(1601, 'code is required');
          }
          const cleanCode =
            suggestedCode.replace(/^\n+|\n+$/g, '').split('\n')[0] ?? '';
          const targetLine = Number(line) || 1;
          setSuggestion({ line: targetLine, code: cleanCode });
          await sendToActiveTab('DUCKY_SUGGEST_LINE', {
            line: targetLine,
            code: cleanCode,
          });
          return 'shown';
        },
        'ducky.highlightLine': async (payload) => {
          const { line, note } = parse(payload);
          const targetLine = Number(line) || 1;
          const cleanNote = String(note ?? '');
          setHighlight({ line: targetLine, note: cleanNote });
          await sendToActiveTab('DUCKY_HIGHLIGHT_LINE', {
            line: targetLine,
            note: cleanNote,
          });
          return 'highlighted';
        },
        'ducky.clearMarks': async () => {
          setSuggestion(null);
          setHighlight(null);
          await sendToActiveTab('DUCKY_CLEAR_MARKS');
          return 'cleared';
        },
        'ducky.runTests': async () => {
          rpcRunInFlightRef.current = true;
          setIsRunningTests(true);
          try {
            const response = (await sendToActiveTab('DUCKY_RUN_TESTS')) as {
              ok?: boolean;
              result?: ResultInfo;
              error?: string;
            };
            if (!response?.ok || !response.result) {
              throw new RpcError(1603, response?.error || 'Failed to run tests');
            }
            setResult(response.result);
            return JSON.stringify(compactLeetCodeRun(response.result));
          } finally {
            setIsRunningTests(false);
            setTimeout(() => {
              rpcRunInFlightRef.current = false;
            }, 1500);
          }
        },
        'ducky.openProblem': async (payload) => {
          const { problemId } = parse(payload);
          const slug = String(problemId ?? '').trim();
          const response = (await sendToActiveTab('DUCKY_OPEN_PROBLEM', {
            problemId: slug,
          })) as { ok?: boolean; error?: string };
          if (!response?.ok) {
            throw new RpcError(1602, response?.error || `Could not open ${slug}`);
          }
          return slug;
        },
      };

      for (const [name, fn] of Object.entries(methods)) {
        room.registerRpcMethod(name, (data) => fn(data.payload));
      }
    },
    [sendToActiveTab],
  );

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
      message: {
        type?: string;
        payload?: unknown;
      },
      sender: { tab?: { id?: number } },
    ) => {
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
            setProblem(message.payload as ProblemInfo);
          }
          break;
        case 'DUCKY_PROBLEM_CHANGED': {
          const payload = message.payload as { problemId?: string } | undefined;
          setResult(null);
          setSuggestion(null);
          setHighlight(null);
          if (payload?.problemId) {
            sendDuckyEvent({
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
            if (isSettledResult(nextResult.status) && !rpcRunInFlightRef.current) {
              sendDuckyEvent({
                type: 'tests_run',
                problemId: latestStateRef.current.problem?.problemId || 'unknown',
                run: compactLeetCodeRun(nextResult),
              });
            }
          }
          break;
        case 'DUCKY_SUGGESTION_ACCEPTED': {
          const accepted = message.payload as SuggestionInfo | undefined;
          setSuggestion(null);
          if (accepted?.code) {
            sendDuckyEvent({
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
  }, [sendDuckyEvent]);

  // Connect to LiveKit and dispatch the Ducky agent.
  const connectVoice = async () => {
    if (roomRef.current || isBusy) return;

    const endpoint = tokenEndpoint.trim() || DEFAULT_TOKEN_ENDPOINT;
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, endpoint);
    } catch {
      // Storage may be unavailable.
    }

    setIsBusy(true);
    setVoiceStatus('connecting');
    setVoiceError('');
    setTranscript([]);

    const room = new Room();
    roomRef.current = room;

    const updateAgentPresence = () => {
      const hasAgent = Array.from(room.remoteParticipants.values()).some(
        (p) => p.kind === ParticipantKind.AGENT,
      );
      setAgentPresent(hasAgent);
      return hasAgent;
    };

    const handleTrackSubscribed = (track: RemoteTrack) => {
      if (track.kind !== Track.Kind.Audio) return;

      const audioElement = track.attach();
      audioElement.autoplay = true;
      audioElement.setAttribute('playsinline', 'true');
      audioContainerRef.current?.appendChild(audioElement);

      void audioElement.play().catch((error) => {
        console.warn('[Ducky] Audio playback requires permission:', error);
      });
    };

    const handleTrackUnsubscribed = (track: RemoteTrack) => {
      track.detach().forEach((element) => element.remove());
    };

    const handleParticipantConnected = () => {
      if (updateAgentPresence()) {
        sendEditorSnapshot(room);
      }
    };

    const handleParticipantDisconnected = () => {
      updateAgentPresence();
    };

    const handleActiveSpeakers = (speakers: Array<{ identity: string; kind?: ParticipantKind }>) => {
      const localId = room.localParticipant.identity;
      setUserSpeaking(speakers.some((s) => s.identity === localId));
      setAgentSpeaking(
        speakers.some(
          (s) => s.identity !== localId && s.kind === ParticipantKind.AGENT,
        ),
      );
    };

    const handleTranscription = (
      segments: TranscriptionSegment[],
      participant?: { identity: string; kind?: ParticipantKind },
    ) => {
      const speaker: 'you' | 'ducky' =
        participant?.kind === ParticipantKind.AGENT ? 'ducky' : 'you';

      setTranscript((prev) => {
        const next = [...prev];
        for (const seg of segments) {
          const text = seg.text.trim();
          if (!text) continue;
          const idx = next.findIndex((item) => item.id === seg.id);
          const entry: TranscriptEntry = {
            id: seg.id,
            speaker,
            text,
            final: seg.final,
          };
          if (idx >= 0) {
            next[idx] = entry;
          } else {
            next.push(entry);
          }
        }
        return next.slice(-MAX_TRANSCRIPT_ITEMS);
      });
    };

    const handleDisconnected = () => {
      roomRef.current = null;
      setVoiceStatus('disconnected');
      setAgentPresent(false);
      setAgentSpeaking(false);
      setUserSpeaking(false);
      setIsMuted(false);
      setIsBusy(false);

      if (audioContainerRef.current) {
        audioContainerRef.current.innerHTML = '';
      }
    };

    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    room.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    room.on(RoomEvent.ParticipantConnected, handleParticipantConnected);
    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    room.on(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakers);
    room.on(RoomEvent.TranscriptionReceived, handleTranscription);
    room.on(RoomEvent.Disconnected, handleDisconnected);

    registerRoomRpcHandlers(room);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room_config: {
            agents: [{ agentName: AGENT_NAME }],
          },
        }),
      });

      if (!response.ok) {
        throw new Error(
          `Token request failed (${response.status}): ${await response.text()}`,
        );
      }

      const connection = await response.json();
      if (!connection.serverUrl || !connection.participantToken) {
        throw new Error('Invalid LiveKit connection details.');
      }

      await room.connect(connection.serverUrl, connection.participantToken);
      await room.localParticipant.setMicrophoneEnabled(true);

      setIsMuted(false);
      setVoiceStatus('connected');
      updateAgentPresence();
      sendEditorSnapshot(room);
    } catch (error) {
      console.error('[Ducky] Connection failed:', error);
      roomRef.current = null;
      await room.disconnect().catch(() => undefined);

      setVoiceStatus('error');
      setVoiceError(
        error instanceof Error ? error.message : 'Unable to connect to Ducky.',
      );
    } finally {
      setIsBusy(false);
    }
  };

  const disconnectVoice = async () => {
    const room = roomRef.current;
    if (!room) return;

    setIsBusy(true);
    try {
      await room.localParticipant.setMicrophoneEnabled(false);
    } catch (error) {
      console.warn('[Ducky] Microphone shutdown:', error);
    }

    await room.disconnect();
    roomRef.current = null;
    setVoiceStatus('disconnected');
    setAgentPresent(false);
    setAgentSpeaking(false);
    setUserSpeaking(false);
    setIsMuted(false);
    setIsBusy(false);
    setVoiceError('');
  };

  const toggleMute = async () => {
    const room = roomRef.current;
    if (!room || room.state !== ConnectionState.Connected) return;
    const nextMuted = !isMuted;
    try {
      await room.localParticipant.setMicrophoneEnabled(!nextMuted);
      setIsMuted(nextMuted);
    } catch (error) {
      console.warn('[Ducky] Failed to toggle microphone:', error);
    }
  };

  const handleRunClick = async () => {
    if (!hasLeetCodeTab || isRunningTests) return;
    setIsRunningTests(true);
    try {
      const response = (await sendToActiveTab('DUCKY_RUN_TESTS')) as {
        ok?: boolean;
        result?: ResultInfo;
        error?: string;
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
      setHighlight(null);
    } catch {
      setHighlight(null);
    }
  };

  // Stream debounced editor snapshots whenever problem/code/result changes.
  useEffect(() => {
    const room = roomRef.current;
    if (!room || voiceStatus !== 'connected') return;

    const timer = setTimeout(() => {
      sendEditorSnapshot(room);
    }, 600);

    return () => clearTimeout(timer);
  }, [problem, code, result, voiceStatus, sendEditorSnapshot]);

  // Clean up room on unmount.
  useEffect(() => {
    return () => {
      const room = roomRef.current;
      roomRef.current = null;
      if (room) {
        void room.disconnect();
      }
    };
  }, []);

  const statusLabel =
    voiceStatus === 'connected'
      ? !agentPresent
        ? 'Waiting for Ducky...'
        : agentSpeaking
          ? 'Speaking'
          : userSpeaking && !isMuted
            ? 'Listening...'
            : isMuted
              ? 'Mic muted'
              : 'Connected'
      : {
          disconnected: 'Not connected',
          connecting: 'Connecting...',
          error: 'Connection error',
        }[voiceStatus];

  const headerStatus =
    voiceStatus === 'connected'
      ? agentPresent
        ? 'Live'
        : 'Joining'
      : hasLeetCodeTab && !needsRefresh
        ? 'Ready'
        : 'Idle';

  const resultToneClass = !result
    ? 'result-status'
    : result.status === 'Accepted'
      ? 'result-success'
      : isSettledResult(result.status)
        ? 'result-error'
        : 'result-status';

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
              voiceStatus === 'connected' && agentPresent
                ? 'dot-live'
                : hasLeetCodeTab && !needsRefresh
                  ? 'dot-ready'
                  : ''
            }`}
          />
          {headerStatus}
        </span>
      </header>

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
              {displayLanguage && <span className="meta-pill">{displayLanguage}</span>}
              {problem.statement && (
                <span className="meta-pill meta-ok">Statement synced</span>
              )}
            </div>
            <p>LeetCode problem detected and ready for voice mentoring.</p>
          </>
        ) : needsRefresh ? (
          <>
            <h3>Refresh LeetCode tab</h3>
            <p>
              Reload this LeetCode tab once so Ducky can attach to the editor.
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
                <span className="section-label">HIGHLIGHT · LINE {highlight.line}</span>
                <button
                  type="button"
                  className="mini-link"
                  onClick={() => void handleClearHighlight()}
                >
                  Clear
                </button>
              </div>
              <p className="hint-note">🦆 {highlight.note || 'Check this line.'}</p>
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

      <section className="code-card">
        <div className="code-heading">
          <h3>Live Code</h3>
          {code && <span className="code-language">{code.language}</span>}
        </div>

        {code ? (
          <>
            <div className="code-meta">
              <span>
                Ln {code.cursorLine || 1} · {code.lineCount} lines
              </span>
              <span className="sync-indicator">● Synced</span>
            </div>

            <pre className="code-preview">
              <code>{code.code || '# Start writing your solution...'}</code>
            </pre>
          </>
        ) : (
          <p className="code-empty">Waiting for your editor code...</p>
        )}
      </section>

      <section className="result-card">
        <div className="result-heading">
          <h3>Execution Result</h3>
          <div className="result-heading-right">
            <span className={resultToneClass}>
              {result?.status || 'Waiting'}
            </span>
            {hasLeetCodeTab && !needsRefresh && (
              <button
                type="button"
                className="run-button"
                onClick={() => void handleRunClick()}
                disabled={isRunningTests}
              >
                {isRunningTests ? 'Running...' : 'Run'}
              </button>
            )}
          </div>
        </div>

        {result ? (
          <>
            {result.passed !== null && result.total !== null && (
              <p className="result-count">
                {result.passed} / {result.total} test cases
              </p>
            )}

            <pre className="result-details">{result.details}</pre>
          </>
        ) : (
          <p className="result-empty">
            Run or submit your solution to see the result here.
          </p>
        )}
      </section>

      <section className="mentor-card">
        <div className="mentor-heading">
          <h3>Voice Mentor</h3>
          <span
            className={voiceStatus === 'connected' ? 'online' : 'offline'}
          >
            {statusLabel}
          </span>
        </div>

        <div
          className={`voice-orb ${
            agentSpeaking
              ? 'orb-speaking'
              : userSpeaking && !isMuted
                ? 'orb-listening'
                : voiceStatus === 'connected'
                  ? 'orb-connected'
                  : ''
          }`}
        >
          {voiceStatus === 'connected' ? '🦆' : '🎙️'}
        </div>

        <p className="voice-message">
          {voiceStatus === 'connected'
            ? agentPresent
              ? 'Ducky can see your problem, code, and cursor. Just start talking!'
              : 'Connected! Waiting for the Ducky agent to join...'
            : voiceStatus === 'connecting'
              ? 'Connecting to your coding companion...'
              : 'Your coding companion is ready when you are.'}
        </p>

        {voiceStatus === 'connected' ? (
          <div className="voice-controls">
            <button
              type="button"
              className={`secondary-button ${isMuted ? 'is-muted' : ''}`}
              onClick={() => void toggleMute()}
              disabled={isBusy}
            >
              {isMuted ? 'Unmute mic' : 'Mute mic'}
            </button>
            <button
              type="button"
              className="connect-button disconnect-button"
              onClick={() => void disconnectVoice()}
              disabled={isBusy}
            >
              {isBusy ? 'Disconnecting...' : 'Disconnect'}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="connect-button"
            onClick={() => void connectVoice()}
            disabled={isBusy || voiceStatus === 'connecting'}
          >
            {isBusy ? 'Connecting...' : 'Connect voice mentor'}
          </button>
        )}

        {transcript.length > 0 && (
          <div className="transcript">
            {transcript.map((entry) => (
              <p
                key={entry.id}
                className={`transcript-line transcript-${entry.speaker} ${
                  entry.final ? '' : 'is-interim'
                }`}
              >
                <span className="transcript-speaker">
                  {entry.speaker === 'ducky' ? 'Ducky' : 'You'}:
                </span>{' '}
                {entry.text}
              </p>
            ))}
          </div>
        )}

        {voiceError && <p className="voice-error">{voiceError}</p>}

        <p className="coming-soon">Powered by LiveKit · Ducky AI Agent</p>

        {/* Remote agent audio is attached here. */}
        <div ref={audioContainerRef} className="audio-container" />
      </section>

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
            onChange={(e) => setTokenEndpoint(e.target.value)}
            placeholder={DEFAULT_TOKEN_ENDPOINT}
          />
        </section>
      )}
    </main>
  );
}

export default App;
