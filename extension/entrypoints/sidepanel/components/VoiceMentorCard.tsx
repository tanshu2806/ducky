import { type FormEvent, useEffect, useRef, useState } from 'react';
import type {
  MentorMode,
  QuickAction,
  ServerHealth,
  TranscriptEntry,
} from '../../../utils/types';
import type { VoiceStatus } from '../hooks/useLiveKitMentor';

interface VoiceMentorCardProps {
  voiceStatus: VoiceStatus;
  voiceError: string;
  isBusy: boolean;
  isMuted: boolean;
  agentPresent: boolean;
  agentSpeaking: boolean;
  userSpeaking: boolean;
  audioLevel: number;
  transcript: TranscriptEntry[];
  serverHealth: ServerHealth;
  mentorMode: MentorMode;
  audioContainerRef: React.RefObject<HTMLDivElement | null>;
  onModeChange: (mode: MentorMode) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onToggleMute: () => void;
  onQuickAction: (action: QuickAction) => void;
  onSendChat: (text: string) => void;
  onCheckHealth: () => void;
}

const MODES: Array<{ id: MentorMode; label: string }> = [
  { id: 'mentor', label: 'Mentor' },
  { id: 'interview', label: 'Interview' },
  { id: 'explain', label: 'Explain' },
];

const QUICK_ACTIONS: Array<{ id: QuickAction; label: string }> = [
  { id: 'hint', label: 'Hint' },
  { id: 'review', label: 'Review' },
  { id: 'complexity', label: 'Complexity' },
  { id: 'dry_run', label: 'Dry run' },
];

export function VoiceMentorCard({
  voiceStatus,
  voiceError,
  isBusy,
  isMuted,
  agentPresent,
  agentSpeaking,
  userSpeaking,
  audioLevel,
  transcript,
  serverHealth,
  mentorMode,
  audioContainerRef,
  onModeChange,
  onConnect,
  onDisconnect,
  onToggleMute,
  onQuickAction,
  onSendChat,
  onCheckHealth,
}: VoiceMentorCardProps) {
  const [draft, setDraft] = useState('');
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const handleTranscriptScroll = () => {
    const el = transcriptRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 24;
  };

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [transcript]);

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
          reconnecting: 'Reconnecting...',
          error: 'Connection error',
        }[voiceStatus];

  const ringScale = 1 + Math.min(0.28, audioLevel * 0.35);
  const ringGlow = Math.round(4 + audioLevel * 18);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    onSendChat(draft);
    setDraft('');
  };

  return (
    <section className="mentor-card">
      <div className="mentor-heading">
        <h3>Voice Mentor</h3>
        <span className={voiceStatus === 'connected' ? 'online' : 'offline'}>
          {statusLabel}
        </span>
      </div>

      <div className="mode-toggle" role="tablist" aria-label="Mentor mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`mode-chip ${mentorMode === m.id ? 'active' : ''}`}
            onClick={() => onModeChange(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="orb-wrapper">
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
          style={
            voiceStatus === 'connected' && audioLevel > 0.02
              ? {
                  transform: `scale(${ringScale.toFixed(3)})`,
                  boxShadow: agentSpeaking
                    ? `0 0 0 ${ringGlow}px rgba(103, 219, 160, 0.24)`
                    : `0 0 0 ${ringGlow}px rgba(142, 156, 255, 0.22)`,
                }
              : undefined
          }
        >
          {voiceStatus === 'connected' ? '🦆' : '🎙️'}
        </div>
      </div>

      <p className="voice-message">
        {voiceStatus === 'connected'
          ? agentPresent
            ? mentorMode === 'interview'
              ? 'Mock interview active — no unprompted hints.'
              : mentorMode === 'explain'
                ? 'Explain mode — ask Ducky to trace concepts step by step.'
                : 'Ducky sees your code, cursor & results. Speak or type below!'
            : 'Connected! Waiting for the Ducky agent to join...'
          : voiceStatus === 'connecting'
            ? 'Connecting to your coding companion...'
            : voiceStatus === 'reconnecting'
              ? 'Connection hiccup — reconnecting automatically...'
              : 'Your coding companion is ready when you are.'}
      </p>

      {voiceStatus === 'connected' || voiceStatus === 'reconnecting' ? (
        <>
          <div className="quick-actions">
            {QUICK_ACTIONS.map((action) => (
              <button
                key={action.id}
                type="button"
                className="quick-chip"
                onClick={() => onQuickAction(action.id)}
                disabled={!agentPresent || voiceStatus === 'reconnecting'}
              >
                {action.label}
              </button>
            ))}
          </div>

          <div className="voice-controls">
            <button
              type="button"
              className={`secondary-button ${isMuted ? 'is-muted' : ''}`}
              onClick={onToggleMute}
              disabled={isBusy || voiceStatus === 'reconnecting'}
            >
              {isMuted ? 'Unmute mic' : 'Mute mic'}
            </button>
            <button
              type="button"
              className="connect-button disconnect-button"
              onClick={onDisconnect}
              disabled={isBusy}
            >
              {isBusy ? 'Disconnecting...' : 'Disconnect'}
            </button>
          </div>

          <form className="chat-form" onSubmit={handleSubmit}>
            <input
              type="text"
              className="chat-input"
              placeholder="Or type a message to Ducky..."
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={!agentPresent || voiceStatus === 'reconnecting'}
            />
            <button
              type="submit"
              className="chat-send"
              disabled={
                !agentPresent ||
                voiceStatus === 'reconnecting' ||
                !draft.trim()
              }
            >
              Send
            </button>
          </form>
        </>
      ) : (
        <>
          <button
            type="button"
            className="connect-button"
            onClick={onConnect}
            disabled={isBusy || voiceStatus === 'connecting'}
          >
            {isBusy ? 'Connecting...' : 'Connect voice mentor'}
          </button>

          <div className="health-row">
            <span
              className={`health-dot health-${serverHealth}`}
              aria-hidden
            />
            <span>
              {serverHealth === 'online'
                ? 'Token server reachable'
                : serverHealth === 'checking'
                  ? 'Checking token server...'
                  : 'Token server offline (run token-server/ or web/)'}
            </span>
            <button
              type="button"
              className="mini-link"
              onClick={onCheckHealth}
            >
              Recheck
            </button>
          </div>
        </>
      )}

      {transcript.length > 0 && (
        <div
          ref={transcriptRef}
          className="transcript"
          onScroll={handleTranscriptScroll}
        >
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
      <div ref={audioContainerRef} className="audio-container" />
    </section>
  );
}
