import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { router } from "expo-router";
import { Platform, Pressable, StyleSheet, View, useWindowDimensions, type ViewStyle } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { durations, Sheet, Text, useTheme, useToast } from "@gryt/ui-native";
import { SFUConnectionState, useSFU } from "@gryt/voice/native";

import { useCalls } from "../connection/CallsProvider";
import { useServerConnection } from "../connection/ConnectionsProvider";
import { canInChannel, canOnServer } from "../connection/permissions";
import { previewImageUrl } from "../chat/linkPreview";
import { useShell } from "../shell/ShellContext";
import { useMe } from "../shell/useMe";
import { AudioRoutePicker } from "./AudioRoutePicker";
import { useTransportLatency } from "./transportLatency";
import { useAudioRoute } from "./useAudioRoute";
import { audioSessionState, presentSystemRoutePicker } from "../../modules/audio-route";
import { readCallSample, readTransportSample, startCallRecorder } from "./callRecorder";
import { useSpeaking } from "./speaking";
import { levelFromAmplitude, levelFromDb, setLevels } from "./SpeakingAvatar";
import { useMembers } from "../connection/MembersProvider";
import { useProfileState } from "../profile/ProfileProvider";
import { VoiceControls } from "./CallControls";
import { VoiceView, type Participant } from "./VoiceView";
import { DEFAULT_CAMERA_PRESET, DEFAULT_SCREEN_PRESET, type QualityPreset } from "./streamQuality";
import { camerasFrom, personStreamIds, sharesFrom, videoStreamIds, withChannelMembers } from "./shares";
import { useCamera, type Facing } from "./useCamera";
import { useScreenShare } from "./useScreenShare";
import { useServerClients } from "./useServerClients";
import { useFraming } from "./framing";
import { useVideoDemand } from "./useVideoDemand";
import type { DrawnBox } from "./videoDemand";
import { useBackToClose } from "../ui/useBackToClose";
import { useSettledOpen } from "../ui/useSettledOpen";
import { settleFailedJoin, staleRing } from "./refusedCall";
import { useAppearance } from "../preferences/appearance";
import { playSound } from "../notify/sounds";
import { setTalkHeld, usePushToTalk } from "./pushToTalk";
import { useTransportDedupe } from "./transportDedupe";
import { gainsByUser, useUserGains } from "./userGains";
import { useUserAudio } from "./userVolumes";
import { UserVolumeSheet, type VolumeTarget } from "./UserVolumeSheet";
import { CallHeader } from "./CallHeader";
import { useAllConversations } from "../connection/AllConversationsProvider";
import { useUnread } from "../connection/unread";
import { useInACall } from "./useInACall";
import { useCoreVoice } from "./useCoreVoice";
import { ChannelScreen } from "../shell/ChannelScreen";
import { useSideStrip, useTwoPane } from "../shell/twoPane";
import { useFold } from "../shell/useFold";

/** Long enough for WebRTC to release the audio session after a hang-up. */
const LEAVE_SOUND_DELAY_MS = 400;


/**
 * What each connection state says out loud. `CONNECTED` says nothing: once you are
 * in a call the tiles are the status.
 */
const SAYS: Partial<Record<SFUConnectionState, string>> = {
  [SFUConnectionState.REQUESTING_ACCESS]: "Asking the server…",
  [SFUConnectionState.CONNECTING]: "Connecting…",
  [SFUConnectionState.RECONNECTING]: "Reconnecting…",
  [SFUConnectionState.DISCONNECTED]: "Not connected",
};

/**
 * The voice view, in a sheet. Driven by `voiceChannel` on the shell rather than a
 * `Sheet.Trigger`, because a row in the channel list opens it.
 */
const CALL_CHAT_WIDTH = 320;

export function VoiceSheet() {
  const theme = useTheme();
  const strip = useSideStrip();
  const twoPane = useTwoPane();
  const fold = useFold();
  const window = useWindowDimensions();
  const {
    server,
    servers,
    voiceChannel,
    setVoiceChannel,
    voiceOpen,
    setVoiceOpen,
    voice,
    toggleVoice,
    setVoice,
  } = useShell();
  const jsSfu = useSFU();
  const coreVoice = useServerConnection().coreVoice ?? null;
  const sfu = useCoreVoice(coreVoice, voice, usePushToTalk()) ?? jsSfu;
  // A call is hung up; a voice channel is only left (GRYT-1785).
  const inACall = useInACall();

  /* A line a second for the bug report while connected, so a call that goes quiet on
   * this phone says which way it stopped (GRYT-1649). */
  const connected = sfu.connectionState === SFUConnectionState.CONNECTED;
  const core = coreVoice !== null;
  const sfuRef = useRef(sfu);
  sfuRef.current = sfu;
  useEffect(() => {
    if (!connected) return;
    return startCallRecorder(
      async () => {
        const now = sfuRef.current;
        if (core) return readTransportSample(now.getTransportLevels?.() ?? null, now.getTransportLatency?.() ?? null);
        const pc = now.getPeerConnection?.() as { getStats?: () => Promise<Map<string, unknown>> } | null | undefined;
        return pc?.getStats ? readCallSample(await pc.getStats()) : null;
      },
      () => audioSessionState(),
      `${Platform.OS} ${String(Platform.Version)}${core ? " rust-core" : ""}`,
    );
  }, [connected, core]);
  /* Your own tile wears your own face, and so your own name. It used to say
   * "You", which is a label: everybody's face came out identical. */
  const me = useMe(voiceChannel !== null).name;
  /* Read here, in the ordinary tree. `Sheet.Content` renders through
   * `@gorhom/portal`, so nothing below it can reach a provider. */
  const members = useMembers();
  const conversations = useAllConversations();
  const unread = useUnread();
  const callEntry = voiceChannel && server
    ? conversations.find((e) => e.host === server.host && e.conversation.conversation_id === voiceChannel.id)
    : undefined;

  // The header's clock counts from the moment the call connected, not when the sheet opened.
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  useEffect(() => {
    if (!voiceChannel) setConnectedAt(null);
    else if (connected) setConnectedAt((was) => was ?? Date.now());
  }, [connected, voiceChannel]);
  const profile = useProfileState();
  const { sounds: soundsOn } = useAppearance();
  /* The socket for `server:clients`, and who this device is, so my own share is
   * not drawn back at me. */
  const { socket, me: session, state } = useServerConnection();

  /* The room's answer from the server's latest list. A call in a DM gets the server-wide one. */
  const details = state.status === "ready" ? state.details : undefined;
  const room = state.status === "ready" ? state.channels.find((c) => c.id === voiceChannel?.id) : undefined;
  const mayInRoom = (permission: string) => canInChannel(room, (p) => canOnServer(details, p), permission);

  /* Which channel the engine was last asked about, so this effect does not
   * re-issue `connect` on every render — `sfu` is a new object each time. */
  const asked = useRef<string | null>(null);

  /**
   * Why the join failed. **`connect` rejects**, and `void sfu.connect(id)` puts a
   * red LogBox over the app on a simulator. The engine still retries.
   */
  const [failure, setFailure] = useState<string | null>(null);

  const { outgoing, cancel } = useCalls();
  /* A call whose room was refused. Kept so a ring the server confirms after the refusal
     is cancelled too, since the ring and the join race. */
  const refusedCall = useRef<string | null>(null);

  /**
   * Where the call comes out. Read only while there is a channel: before one,
   * `AVAudioSession` is not in `playAndRecord`.
   */
  const audio = useAudioRoute(voiceChannel !== null);
  const [routeOpen, setRouteOpen] = useState(false);

  /* Closing the sheet closes the picker with it. Leaving it open means the next
   * call opens with a panel nobody asked for, over a list from the last one. */
  useEffect(() => {
    if (voiceChannel === null) setRouteOpen(false);
  }, [voiceChannel]);

  useEffect(() => {
    const id = voiceChannel?.id ?? null;
    if (asked.current === id) return;
    asked.current = id;
    setFailure(null);

    if (id) refusedCall.current = null;

    /* A call is a conversation's room, not a channel. A failed one also stops the ring and
       closes the sheet, which a channel's failure does not. */
    const isCall = id !== null && state.status === "ready" && !state.channels.some((c) => c.id === id);
    const complain = (error: unknown) => {
      const settled =
        id !== null &&
        settleFailedJoin(
          { id, isCall, current: asked.current },
          { cancelRing: cancel, leave: () => setVoiceChannel(null), say: (title) => toast.show({ title }) },
        );
      if (settled) {
        refusedCall.current = id;
        return;
      }
      setFailure(error instanceof Error ? error.message : String(error));
    };

    if (id) sfu.connect(id).catch(complain);
    else sfu.disconnect().catch(complain);
    /* Not depending on `sfu`: its identity changes every render, and the guard above is
     * what makes this idempotent. */

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceChannel?.id]);

  useEffect(() => {
    const id = refusedCall.current;
    if (id && staleRing(id, outgoing?.conversation_id ?? null)) cancel(id);
  }, [outgoing, cancel]);

  /**
   * A tile per remote stream, and one for you. The member list carries each
   * member's `streamID`, which maps a stream back to a person (GRYT-503).
   */
  const clients = useServerClients(socket);
  const framingByClient = useFraming(socket);

  /* Kept for the session, so the next call opens the way this one was left. */
  const [cameraPreset, setCameraPreset] = useState<QualityPreset>(DEFAULT_CAMERA_PRESET);
  const [screenPreset, setScreenPreset] = useState<QualityPreset>(DEFAULT_SCREEN_PRESET);
  const [facing, setFacing] = useState<Facing>("user");

  /* The camera, when it is wanted and the engine is up. `stream` is the local
   * track: a self view is the camera rather than a round trip through the SFU. */
  const camera = useCamera(sfu, socket, voice.camera && voiceChannel !== null, cameraPreset, facing);

  /* The screen, the same way — except this one can end without Gryt being asked,
   * from the status bar or the notification, which the callback is for. */
  const screenShare = useScreenShare(
    sfu,
    socket,
    voice.screen && voiceChannel !== null,
    useCallback(() => setVoice({ screen: false }), [setVoice]),
    screenPreset,
  );

  /* An admin's mute, off this person's own row in the member list. */
  const self = session?.serverUserId ? members.byId.get(session.serverUserId) : undefined;
  const toast = useToast();

  /* Each person's volume, on their track. The engine plays remote audio itself, so this is
     the one place between a stream and the speaker the app can reach. */
  const userAudio = useUserAudio();
  const byStreamId = members.byStreamId;
  const whoIs = useCallback((streamId: string) => byStreamId.get(streamId)?.serverUserId, [byStreamId]);
  useUserGains(sfu.streams, whoIs, userAudio);
  const setTransportUserGains = sfu.setTransportUserGains;
  useEffect(() => setTransportUserGains?.(gainsByUser(userAudio)), [setTransportUserGains, userAudio]);
  /* A share plays only once you press Watch, and its sound with it (GRYT-1942). Video ids. */
  const [watchedShares, setWatchedShares] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => setWatchedShares(new Set()), [voiceChannel?.id]);
  const unwatchedShareAudio = useMemo(
    () =>
      new Set(
        sharesFrom(clients, voiceChannel?.id ?? null, session?.serverUserId ?? null)
          .filter((share) => share.audioStreamId && !watchedShares.has(share.streamId))
          .map((share) => share.audioStreamId),
      ),
    [clients, voiceChannel?.id, session?.serverUserId, watchedShares],
  );
  /* The WebRTC copy of anyone already heard on the transport. The engine silences it; without
     this the phone played both, a path's latency apart, which sounded like echo (GRYT-1831). */
  useTransportDedupe(sfu.streams, whoIs, sfu.transportUsers, sfu.setDuplicateAudioStreams, unwatchedShareAudio);
  const [volumeTarget, setVolumeTarget] = useState<VolumeTarget | null>(null);

  const pushToTalk = usePushToTalk();
  const membersRef = useRef(members);
  membersRef.current = members;
  /* On the native engine there is no WebRTC mic to measure, so the engine's gate says. */
  const [engineMicSpeaking, setEngineMicSpeaking] = useState(false);
  /* Who is speaking, from the same stats, for the ring on each tile. */
  const speaking = useSpeaking(
    connected,
    useCallback(async () => {
      const pc = sfuRef.current.getPeerConnection?.() as { getStats?: () => Promise<Map<string, unknown>> } | null | undefined;
      return pc?.getStats ? pc.getStats() : null;
    }, []),
    !voice.muted && (!pushToTalk.enabled || pushToTalk.held),
    /* Levels by tile: "me" is the self tile, and a track belongs to the stream it came in on. */
    useCallback((byTrack: ReadonlyMap<string, number>) => {
      const byTile = new Map<string, number>();
      const me = byTrack.get("me");
      if (me !== undefined) byTile.set("me", levelFromAmplitude(me));
      for (const [id, stream] of Object.entries(sfuRef.current.streams)) {
        const level = Math.max(0, ...audioTrackIds(stream).map((track) => byTrack.get(track) ?? 0));
        if (level > 0) byTile.set(id, levelFromAmplitude(level));
      }
      /* The native engine's voice has no WebRTC stats: it says each user's level, and the mic's. */
      const engine = sfuRef.current.getTransportLevels?.();
      if (engine) {
        byTile.set("me", levelFromDb(engine.mic));
        for (const [streamId, member] of membersRef.current.byStreamId) {
          const db = engine.users.get(member.serverUserId);
          if (db !== undefined) byTile.set(streamId, levelFromDb(db));
        }
      }
      setEngineMicSpeaking(engine?.micSpeaking ?? false);
      setLevels(byTile);
    }, []),
  );
  /* Measured on the own transport (GRYT-1836): the round trip to each person through the SFU, and their buffer here. */
  const callLatency = useTransportLatency(
    connected,
    useCallback(() => sfuRef.current.getTransportLatency?.(), []),
  );
  const nameOf = (user: string) => members.all.find((m) => m.serverUserId === user)?.nickname ?? "someone";
  const latencyLine = [
    ...[...callLatency.byUser].map(([user, { rttMs, bufferedMs }]) =>
      [`${nameOf(user)}:`, rttMs !== null && `${Math.round(rttMs)} ms round trip`, bufferedMs !== null && `${Math.round(bufferedMs)} ms buffered`]
        .filter(Boolean)
        .join(" "),
    ),
    /* The rate is named only when it isn't 48 kHz: that's when a call sounds worse (GRYT-1822). */
    ...(callLatency.sampleRate && callLatency.sampleRate !== 48000 ? [`mic at ${callLatency.sampleRate / 1000} kHz`] : []),
  ].join(" · ");
  const serverMuted = self?.isServerMuted === true;
  /* Muting swaps the talk button out mid-press, and its onPressOut goes with it. */
  useEffect(() => {
    if (voice.muted || serverMuted || !voiceOpen) setTalkHeld(false);
  }, [voice.muted, serverMuted, voiceOpen]);

  const videoEverRef = useRef(new Set<string>());
  useEffect(() => {
    videoEverRef.current = new Set();
  }, [voiceChannel?.id]);

  const participants = useMemo<Participant[]>(() => {
    const cameras = camerasFrom(clients, voiceChannel?.id ?? null);
    /* The sender detects their face and sends where it is, keyed by client id (GRYT-1939). */
    const framingOf = (user: string | undefined) => {
      const entry = user ? Object.entries(clients ?? {}).find(([, c]) => c.serverUserId === user && c.cameraEnabled) : undefined;
      return entry ? framingByClient[entry[0]] : undefined;
    };
    /* Ids that are video rather than a person: a camera landing in `streams`
       becomes a tile with no member behind it (GRYT-583). */
    const video = videoStreamIds(clients, voiceChannel?.id ?? null);

    /* Remembered for the call: a camera switched off is no longer named, and lingered as "Someone". */
    for (const id of video) videoEverRef.current.add(id);
    const remote = withChannelMembers(
      personStreamIds(sfu.streams, video, videoEverRef.current),
      members.byStreamId.values(),
      voiceChannel?.id ?? null,
      session?.serverUserId ?? null,
    ).map((id) => [id] as const);

    return [
      {
        id: "me",
        name: self?.nickname ?? me,
        avatarUrl: profile.avatarUrl,
        muted: voice.muted,
        deafened: voice.deafened,
        speaking: speaking.has("me") || engineMicSpeaking,
        /* Mirrored for the front camera only: that one reads as a mirror to whoever holds it. */
        streamURL: camera.stream?.toURL() ?? null,
        mirrored: facing === "user",
        fit: "face" as const,
      },
      ...remote.map(([id]) => {
        const member = members.byStreamId.get(id);
        /* Their camera is a *different* stream from this tile's audio one, so it
         * is looked up by who they are. `server:clients` has that mapping. */
        const cameraStreamId = member?.serverUserId ? cameras.get(member.serverUserId) : undefined;
        const cameraStream = cameraStreamId
          ? (sfu.videoStreams[cameraStreamId] as { toURL?: () => string } | undefined)
          : undefined;
        return {
          id,
          streamURL: cameraStream?.toURL?.() ?? null,
          videoStreamId: cameraStreamId ?? null,
          fit: "face" as const,
          /* Still null rather than "Someone" when nobody knows: the tile draws a
           * face seeded on the stream id, so two unnamed people are two. */
          name: member?.nickname ?? null,
          serverUserId: member?.serverUserId ?? null,
          framing: framingOf(member?.serverUserId),
          avatarUrl: members.avatarUrlFor(member),
          /* The server's view of their microphone, which is the only one there
           * is — the engine reports nothing about a remote track's mute. */
          muted: member?.isMuted,
          /* Already on the wire — the server has sent `isDeafened` on the
           * member list all along and nothing drew it. */
          deafened: member?.isDeafened,
          // Own-transport voice has no track to watch; the engine says who it hears (GRYT-1830).
          speaking:
            audioTrackIds(sfu.streams[id]).some((track) => speaking.has(track)) ||
            (member?.serverUserId ? (sfu.transportSpeaking?.has(member.serverUserId) ?? false) : false),
        };
      }),
      // People in the bridged Discord channel have no stream of their own here, only own-transport audio.
      ...Object.entries(clients ?? {})
        .filter(([, c]) => c.discord && c.serverUserId && c.voiceChannelId === voiceChannel?.id)
        .map(([id, c]) => ({
          id,
          streamURL: null,
          fit: "face" as const,
          name: c.discord?.name ?? null,
          serverUserId: c.serverUserId ?? null,
          avatarUrl: server && c.discord?.avatarId ? previewImageUrl(server.host, c.discord.avatarId) : null,
          discordOnly: true,
          speaking: sfu.transportSpeaking?.has(c.serverUserId ?? "") ?? false,
        })),
    ];
  }, [
    sfu.streams,
    sfu.videoStreams,
    sfu.transportSpeaking,
    voice.muted,
    speaking,
    engineMicSpeaking,
    me,
    self?.nickname,
    members,
    profile.avatarUrl,
    camera.stream,
    facing,
    clients,
    server,
    framingByClient,
    voiceChannel?.id,
    session?.serverUserId,
  ]);

  /**
   * Somebody else's screen. The **server** says who is sharing on `server:clients`;
   * the **engine** has the picture. A share the engine lacks is dropped.
   */
  const shares = useMemo<Participant[]>(() => {
    const drawn: Participant[] = [];
    for (const share of sharesFrom(clients, voiceChannel?.id ?? null, session?.serverUserId ?? null)) {
      const stream = sfu.videoStreams[share.streamId] as { toURL?: () => string } | undefined;
      /* `MediaStream` is the DOM type in the engine's shape; the runtime object is
       * `react-native-webrtc`'s, which has `toURL`. Same cast as `platform/native.ts`. */
      const watching = watchedShares.has(share.streamId);
      const without = (ids: ReadonlySet<string>) => new Set([...ids].filter((id) => id !== share.streamId));
      drawn.push({
        id: `share:${share.streamId}`,
        name: share.name ?? (share.nickname ? `${share.nickname}'s screen` : "A screen"),
        /* Undrawn, so its demand is 0x0 and the SFU sends none of it. */
        streamURL: watching ? (stream?.toURL?.() ?? null) : null,
        videoStreamId: share.streamId,
        fit: "screen",
        ...(watching
          ? { onStopWatching: () => setWatchedShares(without) }
          : { onWatch: () => setWatchedShares((ids) => new Set(ids).add(share.streamId)) }),
      });
    }

    /**
     * And a tile for your own share. **Deliberately not the video**: on a phone the
     * share is the whole screen, which right now is Gryt drawing this tile.
     */
    if (voice.screen && voiceChannel) {
      drawn.push({
        id: "share:me",
        name: screenShare.waiting ? "Starting your screen share…" : "You are sharing your screen",
        streamURL: null,
        fit: "screen",
      });
    }

    return drawn;
  }, [
    clients,
    voiceChannel,
    session?.serverUserId,
    watchedShares,
    sfu.videoStreams,
    voice.screen,
    screenShare.waiting,
  ]);

  /* How big each remote video is drawn, so nobody sends the phone more than it shows. */
  const [drawn, setDrawn] = useState<Map<string, DrawnBox>>(() => new Map());
  const remoteVideoIds = useMemo(() => Object.keys(sfu.videoStreams), [sfu.videoStreams]);
  useVideoDemand(sfu.reportVideoDemand, remoteVideoIds, drawn, voiceOpen && voiceChannel !== null);

  /* Back minimises the call, matching what a dismiss does. Leaving is the Leave
   * button, a different gesture for a different thing. */
  useBackToClose(voiceOpen && voiceChannel !== null, () => setVoiceOpen(false));

  /**
   * Somebody joining or leaving the call you are in. **Counted off the engine's
   * remote streams**, and the first count after connecting is skipped.
   */
  const remoteCount = useMemo(
    () => Object.values(sfu.streams).filter((stream) => !stream.isLocal).length,
    [sfu.streams],
  );
  const previousCount = useRef<number | null>(null);

  useEffect(() => {
    if (!voiceChannel) {
      previousCount.current = null;
      return;
    }
    const before = previousCount.current;
    previousCount.current = remoteCount;
    if (before === null || before === remoteCount) return;
    if (!soundsOn) return;
    /* Always in a call — these are somebody joining or leaving the one you are
     * in — so the audio mode is never touched here. */
    playSound(remoteCount > before ? "peerJoin" : "peerLeave", { inCall: true });
  }, [remoteCount, voiceChannel, soundsOn]);

  /**
   * And one for your own arrival and departure: joining an empty channel was
   * silent. **Separate from the count effect**, which ignores its first reading.
   */
  const wasInCall = useRef(false);
  useEffect(() => {
    const inCall = voiceChannel !== null;
    if (inCall === wasInCall.current) return;
    wasInCall.current = inCall;
    if (!soundsOn) return;
    if (inCall) {
      playSound("connect", { inCall: true });
      return;
    }
    // Played in the call, it was cut off as WebRTC let go of the audio session. Once it has,
    // it's an ordinary sound, and touching the session then is safe (GRYT-578).
    const timer = setTimeout(() => playSound("disconnect"), LEAVE_SOUND_DELAY_MS);
    return () => clearTimeout(timer);
  }, [voiceChannel, soundsOn]);

  /* A refused call closes the sheet within its opening animation. */
  const sheetOpen = useSettledOpen(voiceOpen && voiceChannel !== null, durations.springSlow);

  const status = SAYS[sfu.connectionState];
  const failed = sfu.connectionState === SFUConnectionState.FAILED;
  // Once per failure, after the call lets go of the audio session, like the leave sound.
  useEffect(() => {
    if (!failed || !soundsOn) return;
    const timer = setTimeout(() => playSound("failed"), LEAVE_SOUND_DELAY_MS);
    return () => clearTimeout(timer);
  }, [failed, soundsOn]);

  /* **Prefer `connectionError` over `error`** — it tells a dropped call from an
   * ordinary hang-up. The camera's and the screen's reasons share this line. */
  const problem =
    failure ??
    (failed ? (sfu.connectionError ?? sfu.error ?? "Could not connect") : null) ??
    screenShare.problem ??
    camera.problem;

  /* Open, the chat sits beside the tiles sideways and under them upright, past the fold if there is one. */
  const sideways = window.width > window.height;
  const splitsAcross = fold ? fold.height > fold.width : false;
  const sidewaysChat = fold && splitsAcross ? window.width - fold.x - strip : CALL_CHAT_WIDTH;
  const uprightChat = fold && !splitsAcross ? window.height - fold.y : window.height * 0.4;
  const insets = useSafeAreaInsets();
  const chatSize = sideways ? sidewaysChat : uprightChat;
  const openChatPane = sideways
    ? { top: insets.top, bottom: 0, right: 0, width: chatSize, borderLeftWidth: 1 }
    : { left: 0, right: 0, bottom: 0, height: chatSize, borderTopWidth: 1 };
  const openTilesInset = sideways
    ? { paddingRight: chatSize + (fold?.width ?? 0), paddingBottom: insets.bottom }
    : { paddingBottom: chatSize + (fold?.height ?? 0) };
  const chatPane = twoPane ? openChatPane : null;
  const tilesInset = twoPane ? openTilesInset : { paddingRight: strip };

  return (
    <>
    <CallSurface
      twoPane={twoPane}
      strip={strip}
      style={{ paddingHorizontal: 0, paddingTop: 0, ...tilesInset }}
      open={sheetOpen}
      /* A dismiss minimises: the call keeps running and the bar's phone brings it
       * back. Hanging up is the Leave button. */
      onClose={() => setVoiceOpen(false)}
    >
      {/*
        The horizontal and top padding go, because the tiles run to the edges.
        **The bottom padding stays**, and it is the component's — `space(4)`
        plus the home indicator's inset — which is what keeps the control row
        off the bottom edge. `padding: 0` used to wipe all four.

        `height: "100%"` used to be here too, because `BottomSheetView` sizes
        itself to its content and a `flex: 1` child inside it has nothing to be
        one-of — the tiles collapsed to nothing. It is `Sheet.Content`'s own
        default as of `@gryt/ui-native` 0.11.0, which is what three of three
        callers passing it was telling us. GRYT-516.
      */}
        {chatPane && voiceChannel ? (
          <View style={{ position: "absolute", borderColor: theme.color.border, ...chatPane }}>
            <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>
              <ChannelScreen channelId={voiceChannel.id} />
            </SafeAreaInsetsContext.Provider>
          </View>
        ) : null}
        {voiceChannel && server ? (
          <CallHeader
            host={server.host}
            serverName={servers.find((s) => s.host === server.host)?.name || server.host}
            channelName={voiceChannel.name}
            entry={callEntry}
            since={connectedAt}
            unread={unread[server.host]?.[voiceChannel.id] ?? 0}
            onShrink={() => setVoiceOpen(false)}
            onChat={
              twoPane
                ? undefined
                : () => {
                    setVoiceOpen(false);
                    router.push({ pathname: "/channel/[id]", params: { id: voiceChannel.id } });
                  }
            }
          />
        ) : null}
        {latencyLine ? (
          <Text
            style={{ color: theme.color.muted, fontSize: 12, textAlign: "center", paddingHorizontal: theme.space(4) }}
            accessibilityLabel={`Measured voice delay: ${latencyLine}`}
          >
            {latencyLine}
          </Text>
        ) : null}
        {(status || problem) && (
          <View
            style={{
              paddingHorizontal: theme.space(4),
              paddingVertical: theme.space(2),
              alignItems: "center",
            }}
          >
            <Text
              style={{
                color: problem ? theme.color.danger : theme.color.muted,
                fontSize: 14,
                fontWeight: "600",
                textAlign: "center",
              }}
            >
              {problem ?? status}
            </Text>
          </View>
        )}

        {/*
          The tiles take whatever the controls do not.

          This used to be an explicit floor — the middle snap point's height
          minus the control row's — because with two snap points there was no
          single answer and `BottomSheetView` sizes to its content, so a lone
          `flex: 1` collapsed to nothing. The floor was a guess about the sum,
          and it was wrong in the direction that matters: content taller than
          the sheet, with the controls pushed off the bottom edge.

          One snap point means the sheet has one height, so the box can just
          have what is left. GRYT-401 was about tracking a drag between two
          heights and there is no drag to track any more.
        */}
        <View style={{ flex: 1 }}>
          <VoiceView
            participants={participants}
            selfId="me"
            shares={shares}
            onDrawn={setDrawn}
            onHold={(p) => p.serverUserId && setVolumeTarget({ serverUserId: p.serverUserId, name: p.name })}
          />

          {/*
            Over the tiles rather than above them.

            In the flow it would be a third child of a box whose first one has a
            minimum height, so opening the picker would push the controls past
            the snap point and off the bottom of the sheet. Absolute keeps the
            sheet exactly the size it was.

            The backdrop is what makes a tap anywhere else close it, which is
            the first gesture anybody will try.
          */}
          {routeOpen ? (
            <View
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: 0,
                bottom: 0,
                justifyContent: "flex-end",
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close output picker"
                onPress={() => setRouteOpen(false)}
                style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
              />
              <AudioRoutePicker state={audio} onClose={() => setRouteOpen(false)} />
            </View>
          ) : null}
        </View>

        <VoiceControls
          inACall={inACall}
          route={audio.current}
          routeOpen={routeOpen}
          onRoute={() => {
            // iPhone: Apple's own picker. Android has none, so it keeps Gryt's list.
            if (routeOpen || Platform.OS !== "ios") {
              setRouteOpen((open) => !open);
              return;
            }
            void presentSystemRoutePicker().then((shown) => {
              if (!shown) setRouteOpen(true);
            });
          }}
          muted={voice.muted}
          deafened={voice.deafened}
          serverMuted={serverMuted}
          pushToTalk={pushToTalk.enabled}
          talking={pushToTalk.held}
          onTalk={setTalkHeld}
          serverDeafened={self?.isServerDeafened === true}
          onBlocked={(what) =>
            toast.show({ title: what === "muted" ? "You are server muted by an admin." : "You are server deafened by an admin." })
          }
          camera={voice.camera}
          screen={voice.screen}
          screenWaiting={screenShare.waiting}
          cameraAllowed={!coreVoice && mayInRoom("share_video")}
          screenAllowed={!coreVoice && mayInRoom("share_screen")}
          cameraPreset={cameraPreset}
          onCameraPreset={setCameraPreset}
          onSwitchCamera={() => setFacing((f) => (f === "user" ? "environment" : "user"))}
          screenPreset={screenPreset}
          onScreenPreset={setScreenPreset}
          onSwitchScreen={screenShare.switchSource}
          screenNote={screenShare.note}
          /* Straight onto the shell, which is what `VoiceProvider` builds the
           * engine's config from, rather than a second piece of state. */
          onToggle={toggleVoice}
          onLeave={() => setVoiceChannel(null)}
        />
    </CallSurface>
    {/* Beside the call rather than inside it: a sheet in a portal can't host another. */}
    <UserVolumeSheet target={volumeTarget} onClose={() => setVolumeTarget(null)} />
    </>
  );
}

/** The audio track ids of a remote stream, which is what the stats report a level for. */
function audioTrackIds(entry: unknown): string[] {
  const stream = (entry as { stream?: { getAudioTracks?: () => { id: string }[] } } | undefined)?.stream;
  return stream?.getAudioTracks?.().map((t) => t.id) ?? [];
}

/**
 * A sheet on the phone. Two-pane it holds the channel, and a sheet renders outside the
 * providers a channel needs, so there it's a plain layer in the tree.
 */
function CallSurface({
  twoPane,
  strip,
  style,
  open,
  onClose,
  children,
}: {
  twoPane: boolean;
  strip: number;
  style: ViewStyle;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  if (twoPane) {
    if (!open) return null;
    return (
      <View
        style={[
          StyleSheet.absoluteFill,
          style,
          { right: strip, paddingTop: insets.top, backgroundColor: theme.color.bg },
        ]}
      >
        {children}
      </View>
    );
  }
  return (
    <Sheet
      /* One height, and it is all of it. With two snap points the controls could
         end up below the sheet's own bottom edge, which they did. */
      snapPoints={["100%"]}
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Sheet.Content style={style}>{children}</Sheet.Content>
    </Sheet>
  );
}
