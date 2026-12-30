
import { useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, Track } from 'livekit-client';
import './style.css';

interface ProblemInfo {
  title: string;
  difficulty: string;
  language: string;
  url: string;
}

interface CodeInfo {
  code: string;
  language: string;
  lineCount: number;
}

interface ResultInfo {
  status: string;
  passed: number | null;
  total: number | null;
  details: string;
  timestamp: number;
}

type VoiceStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

const TOKEN_ENDPOINT = 'http://localhost:3000/api/token';
const AGENT_NAME = 'ducky';
const TOPIC_EDITOR = 'ducky.editor';
const MAX_CODE_CHARS = 8000;

function getProblemId(problem: ProblemInfo | null): string {
  if (!problem?.url) return 'unknown';

  try {
    const url = new URL(problem.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const index = parts.indexOf('problems');

    return index >= 0 ? parts[index + 1] || 'unknown' : 'unknown';
  } catch {
    return 'unknown';
  }
}

function App() {
  const [problem, setProblem] = useState<ProblemInfo | null>(null);
  const [code, setCode] = useState<CodeInfo | null>(null);
  const [result, setResult] = useState<ResultInfo | null>(null);

  const [voiceStatus, setVoiceStatus] =
    useState<VoiceStatus>('disconnected');

  const [voiceError, setVoiceError] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);

  // Receive LeetCode updates from the extension content scripts.
  useEffect(() => {
    const handleMessage = (message: {
      type?: string;
      payload?: ProblemInfo | CodeInfo | ResultInfo;
    }) => {
      if (message.type === 'DUCKY_PROBLEM_UPDATE' && message.payload) {
        setProblem(message.payload as ProblemInfo);
      }

      if (message.type === 'DUCKY_CODE_UPDATE' && message.payload) {
        setCode(message.payload as CodeInfo);
      }

      if (message.type === 'DUCKY_RESULT_UPDATE' && message.payload) {
        setResult(message.payload as ResultInfo);
      }
    };

    browser.runtime.onMessage.addListener(handleMessage);

    return () => {
      browser.runtime.onMessage.removeListener(handleMessage);
    };
  }, []);

  // Connect to LiveKit and request the Ducky agent.
  const connectVoice = async () => {
    if (roomRef.current || isBusy) return;

    setIsBusy(true);
    setVoiceStatus('connecting');
    setVoiceError('');

    const room = new Room();
    roomRef.current = room;

    const handleTrackSubscribed = (
      track: import('livekit-client').RemoteTrack
    ) => {
      if (track.kind !== Track.Kind.Audio) return;

      const audioElements = track.attach();

      audioElements.autoplay = true;
      audioElements.setAttribute('playsinline', 'true');

      audioContainerRef.current?.appendChild(audioElements);

      void audioElements.play().catch((error) => {
        console.warn('[Ducky] Audio playback requires permission:', error);
      });
    };

    const handleTrackUnsubscribed = (
      track: import('livekit-client').RemoteTrack
    ) => {
      track.detach().forEach((element) => element.remove());
    };

    const handleDisconnected = () => {
      roomRef.current = null;
      setVoiceStatus('disconnected');
      setIsBusy(false);

      if (audioContainerRef.current) {
        audioContainerRef.current.innerHTML = '';
      }
    };

    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    room.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    room.on(RoomEvent.Disconnected, handleDisconnected);

    try {
      // Request a short-lived participant token and dispatch Ducky.
      const response = await fetch(TOKEN_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          room_config: {
            agents: [{ agentName: AGENT_NAME }],
          },
        }),
      });

      if (!response.ok) {
        throw new Error(
          `Token request failed (${response.status}): ${await response.text()}`
        );
      }

      const connection = await response.json();

      if (
        !connection.serverUrl ||
        !connection.participantToken
      ) {
        throw new Error('Invalid LiveKit connection details.');
      }

      await room.connect(
        connection.serverUrl,
        connection.participantToken
      );

      // Enable microphone after connecting.
      await room.localParticipant.setMicrophoneEnabled(true);

      setVoiceStatus('connected');
    } catch (error) {
      console.error('[Ducky] Connection failed:', error);

      roomRef.current = null;

      await room.disconnect();

      setVoiceStatus('error');
      setVoiceError(
        error instanceof Error
          ? error.message
          : 'Unable to connect to Ducky.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  // Disconnect from LiveKit.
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
    setIsBusy(false);
    setVoiceError('');
  };

  // Send editor snapshots to the Python agent.
  useEffect(() => {
    const room = roomRef.current;

    if (!room || voiceStatus !== 'connected') return;

    const snapshot = {
      problemId: getProblemId(problem),
      title: problem?.title || 'Unknown problem',
      code: (code?.code || '').slice(0, MAX_CODE_CHARS),
      cursorLine: 1,
      lastRun: null,
    };

    const timer = setTimeout(() => {
      if (room.state !== 'connected') return;

      void room.localParticipant.sendText(
        JSON.stringify(snapshot),
        { topic: TOPIC_EDITOR }
      ).catch((error) => {
        console.warn('[Ducky] Failed to send editor snapshot:', error);
      });
    }, 600);

    return () => clearTimeout(timer);
  }, [problem, code, voiceStatus]);

  // Clean up the room when the side panel unmounts.
  useEffect(() => {
    return () => {
      const room = roomRef.current;
      roomRef.current = null;

      if (room) {
        void room.disconnect();
      }
    };
  }, []);

  const statusLabel = {
    disconnected: 'Not connected',
    connecting: 'Connecting...',
    connected: 'Connected',
    error: 'Connection error',
  }[voiceStatus];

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
          <span className="status-dot" />
          Ready
        </span>
      </header>

      <section className="welcome">
        <span className="eyebrow">YOUR AI CODING MENTOR</span>
        <h2>Let's solve problems together.</h2>
        <p>
          I'll guide your thinking, give hints, and help you understand
          the logic. No spoon-fed solutions.
        </p>
      </section>

      <section className="problem-card">
        <span className="section-label">CURRENT PROBLEM</span>

        {problem ? (
          <>
            <h3>{problem.title}</h3>
            <div className="problem-meta">
              <span>{problem.difficulty}</span>
              <span>{problem.language}</span>
            </div>
            <p>LeetCode problem detected successfully.</p>
          </>
        ) : (
          <>
            <h3>Waiting for LeetCode...</h3>
            <p>Open a problem on LeetCode to get started.</p>
          </>
        )}
      </section>

      <section className="code-card">
        <div className="code-heading">
          <h3>Live Code</h3>
          {code && (
            <span className="code-language">{code.language}</span>
          )}
        </div>

        {code ? (
          <>
            <div className="code-meta">
              <span>{code.lineCount} lines</span>
              <span className="sync-indicator">● Synced</span>
            </div>

            <pre className="code-preview">
              <code>{code.code || '# Start writing your solution...'}</code>
            </pre>
          </>
        ) : (
          <p className="code-empty">
            Waiting for your editor code...
          </p>
        )}
      </section>

      <section className="result-card">
        <div className="result-heading">
          <h3>Execution Result</h3>

          <span
            className={
              result?.status === 'Accepted'
                ? 'result-success'
                : 'result-status'
            }
          >
            {result?.status || 'Waiting'}
          </span>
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
            className={
              voiceStatus === 'connected' ? 'online' : 'offline'
            }
          >
            {statusLabel}
          </span>
        </div>

        <div className="voice-orb">
          {voiceStatus === 'connected' ? '🦆' : '🎙️'}
        </div>

        <p className="voice-message">
          {voiceStatus === 'connected'
            ? 'Ducky is listening. Let’s solve this problem together!'
            : voiceStatus === 'connecting'
              ? 'Connecting to your coding companion...'
              : 'Your coding companion is ready when you are.'}
        </p>

        {voiceStatus === 'connected' ? (
          <button
            className="connect-button"
            onClick={disconnectVoice}
            disabled={isBusy}
          >
            {isBusy ? 'Disconnecting...' : 'Disconnect voice mentor'}
          </button>
        ) : (
          <button
            className="connect-button"
            onClick={connectVoice}
            disabled={isBusy || voiceStatus === 'connecting'}
          >
            {isBusy ? 'Connecting...' : 'Connect voice mentor'}
          </button>
        )}

        {voiceError && (
          <p className="voice-error">{voiceError}</p>
        )}

        <p className="coming-soon">
          Powered by LiveKit · Ducky AI Agent
        </p>

        {/* Remote agent audio is attached here. */}
        <div
          ref={audioContainerRef}
          className="audio-container"
        />
      </section>

      <footer>Ducky · Think better. Code smarter.</footer>
    </main>
  );
}

export default App;
