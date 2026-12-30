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
  type MentorMode,
  type ProblemInfo,
  type QuickAction,
  type ResultInfo,
  type ServerHealth,
  type SuggestionInfo,
  type TranscriptEntry,
  isSettledResult,
} from '../../../utils/types';

export type VoiceStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

const AGENT_NAME = 'ducky';
const TOPIC_EDITOR = 'ducky.editor';
const TOPIC_EVENT = 'ducky.event';
const MAX_CODE_CHARS = 8000;
const MAX_STATEMENT_CHARS = 4000;
const MAX_TRANSCRIPT_ITEMS = 10;

const RPC_METHODS = [
  'ducky.suggestLine',
  'ducky.highlightLine',
  'ducky.clearMarks',
  'ducky.runTests',
  'ducky.openProblem',
] as const;

function unregisterRoomRpcHandlers(room: Room) {
  for (const name of RPC_METHODS) {
    try {
      room.unregisterRpcMethod(name);
    } catch {
      // Ignore if not registered or room already closed.
    }
  }
}

export function compactResultPayload(result: ResultInfo | null) {
  if (!result) return null;
  return {
    kind: result.kind,
    status: result.status,
    passed: result.passed,
    total: result.total,
    details: result.details,
    input: result.input ?? null,
    expected: result.expected ?? null,
    output: result.output ?? null,
    stdout: result.stdout ?? null,
    runtime: result.runtime ?? null,
    memory: result.memory ?? null,
    errorMessage: result.errorMessage ?? null,
    errorLine: result.errorLine ?? null,
  };
}

interface UseLiveKitMentorOptions {
  tokenEndpoint: string;
  authToken: string;
  mentorMode: MentorMode;
  problem: ProblemInfo | null;
  code: CodeInfo | null;
  result: ResultInfo | null;
  sendToActiveTab: (type: string, payload?: unknown) => Promise<unknown>;
  onSuggestion: (suggestion: SuggestionInfo | null) => void;
  onHighlight: (highlight: HighlightInfo | null) => void;
  onResult: (result: ResultInfo) => void;
  onRunningTests: (running: boolean) => void;
}

export function useLiveKitMentor({
  tokenEndpoint,
  authToken,
  mentorMode,
  problem,
  code,
  result,
  sendToActiveTab,
  onSuggestion,
  onHighlight,
  onResult,
  onRunningTests,
}: UseLiveKitMentorOptions) {
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>('disconnected');
  const [voiceError, setVoiceError] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [agentPresent, setAgentPresent] = useState(false);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [serverHealth, setServerHealth] = useState<ServerHealth>('checking');

  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const rpcRunInFlightRef = useRef(false);
  const connectAttemptRef = useRef(0);
  const lastAudioLevelRef = useRef(0);
  const lastSentSnapshotRef = useRef('');
  const latestRef = useRef({ problem, code, result, mentorMode });
  latestRef.current = { problem, code, result, mentorMode };

  const callbacksRef = useRef({
    sendToActiveTab,
    onSuggestion,
    onHighlight,
    onResult,
    onRunningTests,
  });
  callbacksRef.current = {
    sendToActiveTab,
    onSuggestion,
    onHighlight,
    onResult,
    onRunningTests,
  };

  const checkServerHealth = useCallback(async () => {
    setServerHealth('checking');
    const endpoint = tokenEndpoint.trim();
    if (!endpoint) {
      setServerHealth('offline');
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const parsed = new URL(endpoint);
      const healthUrl = `${parsed.origin}/health`;
      const response = await fetch(healthUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      // Token server returns 200 on /health; Next.js dev server returns 404 (still reachable!).
      if (response.ok) {
        const data = await response.json().catch(() => null);
        setServerHealth(data && data.ok === false ? 'offline' : 'online');
      } else if (response.status === 404) {
        setServerHealth('online');
      } else {
        setServerHealth('offline');
      }
    } catch {
      setServerHealth('offline');
    } finally {
      clearTimeout(timer);
    }
  }, [tokenEndpoint]);

  useEffect(() => {
    void checkServerHealth();
  }, [checkServerHealth]);

  const sendEditorSnapshot = useCallback(
    (room: Room | null, force = false) => {
      if (!room || room.state !== ConnectionState.Connected) return;
      const { problem: p, code: c, result: r, mentorMode: mode } = latestRef.current;

      const snapshot = {
        source: 'leetcode',
        mentorMode: mode,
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
        cursorColumn: c?.cursorColumn || 1,
        selectedCode: (c?.selectedCode || '').slice(0, 1000),
        lastRun: r && isSettledResult(r.status) ? compactResultPayload(r) : null,
      };

      const serialized = JSON.stringify(snapshot);
      if (!force && serialized === lastSentSnapshotRef.current) return;
      lastSentSnapshotRef.current = serialized;

      void room.localParticipant
        .sendText(serialized, { topic: TOPIC_EDITOR })
        .catch((error) => {
          lastSentSnapshotRef.current = '';
          console.warn('[Ducky] Failed to send editor snapshot:', error);
        });
    },
    [],
  );

  const sendEvent = useCallback((event: Record<string, unknown>) => {
    const room = roomRef.current;
    if (!room || room.state !== ConnectionState.Connected) return;

    void room.localParticipant
      .sendText(JSON.stringify(event), { topic: TOPIC_EVENT })
      .catch((error) => {
        console.warn('[Ducky] Failed to send event:', error);
      });
  }, []);

  const sendQuickAction = useCallback(
    (action: QuickAction) => {
      sendEvent({ type: 'quick_action', action });
    },
    [sendEvent],
  );

  const sendChatMessage = useCallback(
    (text: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const room = roomRef.current;
      if (!room || room.state !== ConnectionState.Connected) return;

      setTranscript((prev) =>
        [
          ...prev,
          {
            id: `local-${Date.now()}`,
            speaker: 'you' as const,
            text: cleaned,
            final: true,
          },
        ].slice(-MAX_TRANSCRIPT_ITEMS),
      );
      sendEvent({ type: 'user_message', text: cleaned });
    },
    [sendEvent],
  );

  const registerRoomRpcHandlers = useCallback((room: Room) => {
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
        callbacksRef.current.onSuggestion({ line: targetLine, code: cleanCode });
        await callbacksRef.current.sendToActiveTab('DUCKY_SUGGEST_LINE', {
          line: targetLine,
          code: cleanCode,
        });
        return 'shown';
      },
      'ducky.highlightLine': async (payload) => {
        const { line, note } = parse(payload);
        const targetLine = Number(line) || 1;
        const cleanNote = String(note ?? '');
        callbacksRef.current.onHighlight({ line: targetLine, note: cleanNote });
        await callbacksRef.current.sendToActiveTab('DUCKY_HIGHLIGHT_LINE', {
          line: targetLine,
          note: cleanNote,
        });
        return 'highlighted';
      },
      'ducky.clearMarks': async () => {
        callbacksRef.current.onSuggestion(null);
        callbacksRef.current.onHighlight(null);
        await callbacksRef.current.sendToActiveTab('DUCKY_CLEAR_MARKS');
        return 'cleared';
      },
      'ducky.runTests': async () => {
        rpcRunInFlightRef.current = true;
        callbacksRef.current.onRunningTests(true);
        try {
          const response = (await callbacksRef.current.sendToActiveTab(
            'DUCKY_RUN_TESTS',
          )) as {
            ok?: boolean;
            result?: ResultInfo;
            error?: string;
          };
          if (!response?.ok || !response.result) {
            throw new RpcError(1603, response?.error || 'Failed to run tests');
          }
          callbacksRef.current.onResult(response.result);
          return JSON.stringify(compactResultPayload(response.result));
        } finally {
          callbacksRef.current.onRunningTests(false);
          setTimeout(() => {
            rpcRunInFlightRef.current = false;
          }, 1500);
        }
      },
      'ducky.openProblem': async (payload) => {
        const { problemId } = parse(payload);
        const slug = String(problemId ?? '').trim();
        const response = (await callbacksRef.current.sendToActiveTab(
          'DUCKY_OPEN_PROBLEM',
          { problemId: slug },
        )) as { ok?: boolean; error?: string };
        if (!response?.ok) {
          throw new RpcError(1602, response?.error || `Could not open ${slug}`);
        }
        return slug;
      },
    };

    for (const [name, fn] of Object.entries(methods)) {
      room.registerRpcMethod(name, (data) => fn(data.payload));
    }
  }, []);

  const connect = useCallback(async () => {
    if (roomRef.current || isBusy) return;

    const endpoint = tokenEndpoint.trim();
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
        sendEditorSnapshot(room, true);
      }
    };

    const handleParticipantDisconnected = () => {
      updateAgentPresence();
    };

    const handleActiveSpeakers = (
      speakers: Array<{ identity: string; kind?: ParticipantKind }>,
    ) => {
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

    const handleReconnecting = () => {
      setVoiceStatus('reconnecting');
      setAgentSpeaking(false);
      setUserSpeaking(false);
      setAudioLevel(0);
    };

    const handleReconnected = () => {
      setVoiceStatus('connected');
      updateAgentPresence();
      sendEditorSnapshot(room, true);
    };

    const handleDisconnected = () => {
      roomRef.current = null;
      setVoiceStatus('disconnected');
      setAgentPresent(false);
      setAgentSpeaking(false);
      setUserSpeaking(false);
      setAudioLevel(0);
      setIsMuted(false);
      setIsBusy(false);

      if (audioContainerRef.current) {
        audioContainerRef.current.replaceChildren();
      }
      unregisterRoomRpcHandlers(room);
    };

    const attemptId = ++connectAttemptRef.current;

    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    room.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    room.on(RoomEvent.ParticipantConnected, handleParticipantConnected);
    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    room.on(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakers);
    room.on(RoomEvent.TranscriptionReceived, handleTranscription);
    room.on(RoomEvent.Reconnecting, handleReconnecting);
    room.on(RoomEvent.Reconnected, handleReconnected);
    room.on(RoomEvent.Disconnected, handleDisconnected);

    registerRoomRpcHandlers(room);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authToken.trim()) {
        headers.Authorization = `Bearer ${authToken.trim()}`;
      }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          room_config: {
            agents: [{ agentName: AGENT_NAME }],
          },
        }),
      });

      if (connectAttemptRef.current !== attemptId) {
        unregisterRoomRpcHandlers(room);
        await room.disconnect().catch(() => undefined);
        return;
      }

      if (!response.ok) {
        if (response.status === 401) {
          throw new Error('Authentication failed (401). Check your Bearer token in Settings.');
        }
        if (response.status === 403) {
          throw new Error('Origin blocked (403). Add this extension ID to ALLOWED_ORIGINS on the server.');
        }
        if (response.status === 429) {
          throw new Error('Too many requests (429). Wait a minute and try again.');
        }
        throw new Error(
          `Token request failed (${response.status}): ${await response.text()}`,
        );
      }

      const connection = await response.json();
      if (!connection.serverUrl || !connection.participantToken) {
        throw new Error('Invalid LiveKit connection details.');
      }

      await room.connect(connection.serverUrl, connection.participantToken);
      if (connectAttemptRef.current !== attemptId) {
        unregisterRoomRpcHandlers(room);
        await room.disconnect().catch(() => undefined);
        return;
      }

      await room.localParticipant.setMicrophoneEnabled(true);
      if (connectAttemptRef.current !== attemptId) {
        unregisterRoomRpcHandlers(room);
        await room.disconnect().catch(() => undefined);
        return;
      }

      setServerHealth('online');
      setIsMuted(false);
      setVoiceStatus('connected');
      updateAgentPresence();
      sendEditorSnapshot(room, true);
    } catch (error) {
      if (connectAttemptRef.current !== attemptId) {
        unregisterRoomRpcHandlers(room);
        await room.disconnect().catch(() => undefined);
        return;
      }
      console.error('[Ducky] Connection failed:', error);
      roomRef.current = null;
      lastSentSnapshotRef.current = '';
      unregisterRoomRpcHandlers(room);
      await room.disconnect().catch(() => undefined);

      setVoiceStatus('error');
      const rawMessage =
        error instanceof Error ? error.message : 'Unable to connect to Ducky.';
      const friendlyMessage = /NotAllowedError|Permission denied/i.test(rawMessage)
        ? 'Microphone permission denied. Allow microphone access for this extension and try again.'
        : /Failed to fetch|NetworkError/i.test(rawMessage)
          ? 'Could not reach the token server. Make sure it is running or update Settings.'
          : rawMessage;
      setVoiceError(friendlyMessage);
      void checkServerHealth();
    } finally {
      if (connectAttemptRef.current === attemptId) {
        setIsBusy(false);
      }
    }
  }, [
    authToken,
    checkServerHealth,
    isBusy,
    registerRoomRpcHandlers,
    sendEditorSnapshot,
    tokenEndpoint,
  ]);

  const disconnect = useCallback(async () => {
    connectAttemptRef.current += 1;
    const room = roomRef.current;
    if (!room) return;

    setIsBusy(true);
    try {
      await room.localParticipant.setMicrophoneEnabled(false);
    } catch (error) {
      console.warn('[Ducky] Microphone shutdown:', error);
    }

    unregisterRoomRpcHandlers(room);
    await room.disconnect();
    roomRef.current = null;
    setVoiceStatus('disconnected');
    setAgentPresent(false);
    setAgentSpeaking(false);
    setUserSpeaking(false);
    setAudioLevel(0);
    setIsMuted(false);
    setIsBusy(false);
    setVoiceError('');
  }, []);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;
    if (!room || room.state !== ConnectionState.Connected) return;
    const nextMuted = !isMuted;
    try {
      await room.localParticipant.setMicrophoneEnabled(!nextMuted);
      setIsMuted(nextMuted);
    } catch (error) {
      console.warn('[Ducky] Failed to toggle microphone:', error);
    }
  }, [isMuted]);

  // Smooth real-time audio meter while connected (skip redundant re-renders when silent).
  useEffect(() => {
    if (voiceStatus !== 'connected') {
      if (lastAudioLevelRef.current !== 0) {
        lastAudioLevelRef.current = 0;
        setAudioLevel(0);
      }
      return;
    }

    const timer = setInterval(() => {
      const room = roomRef.current;
      if (!room || room.state !== ConnectionState.Connected) {
        if (lastAudioLevelRef.current !== 0) {
          lastAudioLevelRef.current = 0;
          setAudioLevel(0);
        }
        return;
      }
      const localLevel = room.localParticipant.audioLevel || 0;
      let agentLevel = 0;
      for (const participant of room.remoteParticipants.values()) {
        if (participant.kind === ParticipantKind.AGENT) {
          agentLevel = Math.max(agentLevel, participant.audioLevel || 0);
        }
      }
      const next = Math.min(1, Math.max(localLevel, agentLevel));
      if (Math.abs(next - lastAudioLevelRef.current) > 0.015 || (next === 0 && lastAudioLevelRef.current !== 0)) {
        lastAudioLevelRef.current = next;
        setAudioLevel(next);
      }
    }, 120);

    return () => clearInterval(timer);
  }, [voiceStatus]);

  // Debounced live editor snapshot streaming.
  useEffect(() => {
    const room = roomRef.current;
    if (!room || voiceStatus !== 'connected') return;

    const timer = setTimeout(() => {
      sendEditorSnapshot(room);
    }, 600);

    return () => clearTimeout(timer);
  }, [problem, code, result, mentorMode, voiceStatus, sendEditorSnapshot]);

  // Notify agent when mentor mode switches mid-session.
  useEffect(() => {
    if (voiceStatus === 'connected') {
      sendEvent({ type: 'mode_changed', mode: mentorMode });
    }
  }, [mentorMode, voiceStatus, sendEvent]);

  // Clean up on unmount (invalidating any in-flight connect attempt).
  useEffect(() => {
    return () => {
      connectAttemptRef.current += 1;
      const room = roomRef.current;
      roomRef.current = null;
      if (room) {
        unregisterRoomRpcHandlers(room);
        void room.disconnect();
      }
    };
  }, []);

  return {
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
    audioContainerRef,
    rpcRunInFlightRef,
    connect,
    disconnect,
    toggleMute,
    sendEvent,
    sendQuickAction,
    sendChatMessage,
    checkServerHealth,
  };
}
