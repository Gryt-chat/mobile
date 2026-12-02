import { SFUConnectionState, type SFUInterface } from "@gryt/voice/native";
import { useEffect, useMemo, useRef, useState } from "react";
import { requestRecordingPermissionsAsync } from "expo-audio";
import { PermissionsAndroid, Platform } from "react-native";

import type { CoreVoiceLink } from "../connection/rustCore";
import type { VoiceState } from "../shell/ShellContext";
import { callAfter, heardFrom, IDLE_CALL, sameSet, type CoreCall, type CoreHeard } from "./coreVoice";
import type { PushToTalk } from "./talkGate";

const SFU_STATE: Record<CoreCall, SFUConnectionState> = {
  idle: SFUConnectionState.DISCONNECTED,
  asking: SFUConnectionState.REQUESTING_ACCESS,
  connecting: SFUConnectionState.CONNECTING,
  connected: SFUConnectionState.CONNECTED,
  failed: SFUConnectionState.FAILED,
};

const NOBODY: ReadonlySet<string> = new Set();
const ENGINE_FRAME_MS = 2.5;

async function micAllowed(): Promise<boolean> {
  if (Platform.OS === "ios") return (await requestRecordingPermissionsAsync()).granted;
  if (Platform.OS !== "android") return true;
  return (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO)) === PermissionsAndroid.RESULTS.GRANTED;
}

export function useCoreVoice(link: CoreVoiceLink | null, voice: VoiceState, pushToTalk: PushToTalk): SFUInterface | null {
  const [state, setState] = useState(IDLE_CALL);
  const [channel, setChannel] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(NOBODY);
  const heard = useRef<CoreHeard | null>(null);
  const waiting = useRef<{ resolve: () => void; reject: (error: Error) => void } | null>(null);
  const stateRef = useRef(state);

  useEffect(() => {
    if (!link) return;
    return link.listen((event) => {
      if (event.type === "voice_report") {
        const now = heardFrom(event);
        heard.current = now;
        setSpeaking((was) => (sameSet(was, now.speaking) ? was : now.speaking));
        return;
      }
      const next = callAfter(stateRef.current, event);
      if (next === stateRef.current) return;
      stateRef.current = next;
      setState(next);
      if (next.call === "connected") waiting.current?.resolve();
      if (next.call === "failed") {
        waiting.current?.reject(new Error(next.error ?? "Voice failed."));
        link.send({ type: "voice_leave" });
      }
      if (next.call === "connected" || next.call === "failed") waiting.current = null;
      if (next.call !== "connected") heard.current = null;
    });
  }, [link]);

  const talking = !pushToTalk.enabled || pushToTalk.held;
  useEffect(() => {
    if (link && channel) link.send({ type: "voice_mute", muted: voice.muted, deafened: voice.deafened, talking });
  }, [link, channel, voice.muted, voice.deafened, talking]);

  return useMemo<SFUInterface | null>(() => {
    if (!link) return null;
    const connectionState = SFU_STATE[state.call];
    const connected = state.call === "connected";
    const begin = (next: CoreCall) => {
      stateRef.current = { call: next, error: null };
      setState(stateRef.current);
    };
    return {
      streams: {},
      videoStreams: {},
      streamSources: {},
      error: state.error,
      connectionError: state.error,
      connectionState,
      isConnected: connected,
      isConnecting: state.call === "asking" || state.call === "connecting",
      currentServerConnected: "",
      currentChannelConnected: channel ?? "",
      transportSpeaking: speaking,
      transportUsers: NOBODY,
      connect: async (channelId: string) => {
        waiting.current?.reject(new Error("Joined another channel."));
        if (!(await micAllowed())) throw new Error("Gryt needs the microphone for voice.");
        setChannel(channelId);
        begin("asking");
        await new Promise<void>((resolve, reject) => {
          waiting.current = { resolve, reject };
          link.send({ type: "voice_join", channel_id: channelId });
        });
      },
      disconnect: async (onDisconnect?: () => void) => {
        waiting.current = null;
        setChannel(null);
        begin("idle");
        link.send({ type: "voice_leave" });
        onDisconnect?.();
      },
      addVideoTrack: () => {},
      removeVideoTrack: () => {},
      addScreenVideoTrack: () => {},
      removeScreenVideoTrack: () => {},
      addScreenAudioTrack: () => {},
      removeScreenAudioTrack: () => {},
      getPeerConnection: () => null,
      setTransportUserGains: (gains) => link.send({ type: "voice_gains", gains: Object.fromEntries(gains) }),
      setDuplicateAudioStreams: () => {},
      getTransportLevels: () => {
        const h = heard.current;
        return h && { users: h.users, mic: h.mic, micSpeaking: h.micSpeaking, output: null };
      },
      getTransportLatency: () => {
        const h = heard.current;
        return (
          h && {
            frameMs: ENGINE_FRAME_MS,
            inputMs: null,
            outputMs: null,
            bufferedByUser: h.bufferedByUser,
            sampleRate: null,
            rttByUser: h.rttByUser,
            concealedByUser: h.concealedByUser,
          }
        );
      },
    };
  }, [link, state, channel, speaking]);
}
