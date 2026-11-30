import { VoiceConfigProvider, VoiceSingletonHooks, type VoiceTarget } from "@gryt/voice/native";
import { useEffect, useMemo, type ReactNode } from "react";
import { AppState, Platform } from "react-native";

import { callService } from "../../modules/call-service";

import { useServerConnection } from "../connection/ConnectionsProvider";
import { VideoCeilingSync } from "./VideoCeilingSync";
import { useShell } from "../shell/ShellContext";
import { nativeAudio, voiceConfigFrom } from "./config";
import { setTalkHeld, usePushToTalk } from "./pushToTalk";
import { useVoiceQuality } from "./voiceQuality";
import { createRoomCoordinator } from "./roomCoordinator";
import { useAnnounceVoiceState } from "./useAnnounceVoiceState";

/**
 * Hands the voice engine the two things it cannot work out for itself: the settings, and
 * how to ask this server for a room. A null target is "nothing to do", not an error.
 */
export function VoiceProvider({ children }: { children?: ReactNode }) {
  const { socket, online, state, coreVoice } = useServerConnection();
  const { voice, voiceChannel } = useShell();

  /* The other half of muting: `voiceConfigFrom` makes the microphone go quiet, and this
   * is what makes anybody else know it did. */
  useAnnounceVoiceState(coreVoice ? null : socket, online, voice, voiceChannel?.id ?? null);

  const host = state.status === "ready" ? (state.details?.server_id ?? "") : "";

  /* Rebuilt only when the socket changes: a coordinator carries the listeners for an
   * in-flight access request. */
  const target = useMemo<VoiceTarget | null>(() => {
    if (!socket) return null;
    return { id: host || "server", room: createRoomCoordinator(socket, host || "server") };
  }, [socket, host]);

  const stunHosts = state.status === "ready" ? state.stunHosts : [];

  /* A held talk button closes when the call ends or the app leaves the screen: nothing can
   * be held on a lock screen, and a lifted finger there never reaches onPressOut. */
  const pushToTalk = usePushToTalk();
  const bitrateKbps = useVoiceQuality();
  const inCall = voiceChannel !== null;
  useEffect(() => {
    if (!inCall) setTalkHeld(false);
  }, [inCall]);
  useEffect(() => {
    if (!inCall || !nativeAudio || Platform.OS !== "android") return;
    callService.start();
    return () => callService.stop();
  }, [inCall]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") setTalkHeld(false);
    });
    return () => subscription.remove();
  }, []);

  /* This one *should* change with the settings — it is what re-renders the
   * engine's hooks when somebody mutes. */
  const config = useMemo(
    () => voiceConfigFrom({ voice, stunHosts, pushToTalk, bitrateKbps }),
    [voice, stunHosts, pushToTalk, bitrateKbps],
  );

  return (
    <VoiceConfigProvider config={config} target={target}>
      {/* Runs the body of every singleton hook in the package, once.
       *
       * Without it nothing fails. `useSFU()` hands back its initial value
       * forever, so `connect()` is the no-op from that object: it typechecks,
       * it builds, the promise resolves, and no request ever reaches the
       * server. The package's own comment predicts exactly that, and this was
       * still missed the first time — found by watching a server log stay
       * empty while the app reported success. */}
      <VoiceSingletonHooks />
      <VideoCeilingSync />
      {children}
    </VoiceConfigProvider>
  );
}
