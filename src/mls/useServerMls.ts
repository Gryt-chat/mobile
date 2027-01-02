import { attachmentUrl } from "../chat/files";
import { useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";

import type { MlsDmContent } from "@gryt/core";

import {
  getLocalArchiveSnapshot,
  type LocalArchive,
  openLocalArchive,
  subscribeToLocalArchive,
  useLocalArchive,
} from "../archive/localArchive";
import { evaluateMobileMemberKeys } from "../connection/memberKeys";
import { peerPinStore } from "../connection/peerPins";
import { waitForProof } from "../connection/proofGate";
import { dmScopeFor } from "../connection/pins";
import type { Member } from "../connection/types";
import { approveAsksOn } from "../account/approveAsks";
import { deviceName } from "../account/deviceName";
import { readAccountTokens } from "../account/tokens";
import { newMlsDevice, ownPersonPublicKey, personKeyBindingFor } from "../identity/personKey";
import { identityScopeFor } from "../identity/scope";
import { noteArchived } from "../pairing/activeApprover";
import { checkOwnDevices } from "../pairing/deviceNotices";
import type { DeviceNotice } from "../pairing/newDeviceNotice";
import { publishDmKey, sayIfIdRefused } from "../connection/publishDmKey";
import { useServerMlsCapability } from "./capability";
import { createModeOnlySource } from "./modeOnly";
import { otherIdentitySource } from "./otherIdentity";
import { publishMlsSource } from "./registry";
import {
  authTimeOf,
  clearRemovedHere,
  markRemovedHere,
  onRemovedCleared,
  removedHereAt,
  removedSource,
  stillRemoved,
} from "./removedHere";
import { retireOldDevices } from "./retireDevices";
import { seenOnMlsFor } from "./seenOnMls";
import { createMlsSession, openImportBundle, type MlsSession, type SessionSocket } from "./session";
import { publishPersonKey } from "./publishPersonKey";
import { createRustMls, useRustDms } from "./rustMls";

/** How long to wait for the member list before starting anyway. */
const MEMBERS_WAIT_MS = 5000;

const DEVICE_NAME = deviceName();

/** A session being closed, per host. The next one waits for it, so two drivers never share a store. */
const retiring = new Map<string, Promise<void>>();

/** The archive, now or once Try again or a clear opens it. `stop` gives up waiting. */
function whenArchiveOpens(): { archive: Promise<LocalArchive>; stop: () => void } {
  let stop = () => {};
  const archive = openLocalArchive().catch(
    () =>
      new Promise<LocalArchive>((resolve) => {
        const off = subscribeToLocalArchive(() => {
          if (getLocalArchiveSnapshot().status.kind !== "open") return;
          off();
          resolve(openLocalArchive());
        });
        stop = off;
      }),
  );
  return { archive, stop: () => stop() };
}

const fetchUploadFrom = (host: string) => async (fileId: string) => {
  const resp = await fetch(attachmentUrl(host, fileId));
  if (!resp.ok) throw new Error(`Upload fetch failed (${resp.status})`);
  return new Uint8Array(await resp.arrayBuffer());
};

function ownDevicesCheck(host: string, scope: string, session: MlsSession, onNew?: (notice: DeviceNotice) => void) {
  return { host, scope, list: () => session.ownDevices(), onNew };
}

/** Wiped again on every start while it holds, so a crash between marking and wiping leaves nothing. */
async function stillRemovedHere(scope: string, archive: LocalArchive): Promise<boolean> {
  const at = await removedHereAt(scope);
  if (at === null) return false;
  if (!stillRemoved(at, authTimeOf((await readAccountTokens())?.accessToken))) {
    await clearRemovedHere(scope);
    return false;
  }
  await archive.wipeServer(scope);
  return true;
}

/**
 * MLS for one server: a session while signed in there, and on every connect, pin the member
 * list's person keys, publish ours and catch up. The DM screen reads the session.
 */
export function useServerMls({
  host,
  socket,
  online,
  ready,
  serverUserId,
  getAccessToken,
  senderName,
  onDelivered,
  onNewOwnDevice,
}: {
  host: string;
  /** Your name on this server, for the line a DM shows on the other person's phone. */
  senderName: string;
  socket: Socket | null;
  online: boolean;
  ready: boolean;
  serverUserId: string | null;
  getAccessToken: () => Promise<string | null>;
  /** A new message from somebody else, once archived: counted, and toasted when `live`. */
  onDelivered?: (message: {
    conversationId: string;
    senderId: string;
    content: Extract<MlsDmContent, { type: "message" }> | null;
    live: boolean;
  }) => void;
  /** One of your own devices showed up here that this phone didn't link, for a toast (GRYT-1576). */
  onNewOwnDevice?: (notice: DeviceNotice) => void;
}): void {
  const senderNameRef = useRef(senderName);
  senderNameRef.current = senderName;
  const advertised = useServerMlsCapability(host);
  // A server that never sends `server:info` has no MLS; the driver still answers modeFor.
  const capability = advertised ?? null;
  const [session, setSession] = useState<MlsSession | null>(null);
  const [dmScope, setDmScope] = useState<string | null>(null);
  // A clear hands every session a new archive, so each one starts again on it.
  const { epoch: archiveEpoch } = useLocalArchive();
  // Goes up when the server removes this phone, so the session gives way to the removed source.
  const [removals, setRemovals] = useState(0);
  useEffect(() => onRemovedCleared(() => setRemovals((n) => n + 1)), []);
  const rust = useRustDms(host);
  const onDeliveredRef = useRef(onDelivered);
  onDeliveredRef.current = onDelivered;
  const onNewOwnDeviceRef = useRef(onNewOwnDevice);
  onNewOwnDeviceRef.current = onNewOwnDevice;

  useEffect(() => {
    if (!rust || !serverUserId) return;
    const storeScope = identityScopeFor(host);
    const checkMine = () => void checkOwnDevices(ownDevicesCheck(host, storeScope, made, onNewOwnDeviceRef.current));
    const made = createRustMls({
      send: rust.send,
      storeScope,
      me: serverUserId,
      capability,
      messages: openLocalArchive().then((archive) => archive.messages),
      openBundle: (conversationId, content) => openImportBundle(fetchUploadFrom(host), conversationId, content),
      onOwnDevicesChanged: checkMine,
      onDelivered: (message) => onDeliveredRef.current?.(message),
    });
    const off = rust.listen(made.handle);
    // As after the TypeScript session's start(): each time the core's driver is up again.
    const offReady = rust.listen((event) => {
      if (event.type === "mls_ready") checkMine();
    });
    publishMlsSource(host, made);
    // The core decides, from the server's refusal; the app only shows it.
    const offOther = rust.listen((event) => event.type === "mls_other_identity" && publishMlsSource(host, otherIdentitySource(made, event.registered)));
    return () => {
      off();
      offReady();
      offOther();
      void made.dispose();
      publishMlsSource(host, null);
    };
  }, [host, rust, serverUserId, capability]);

  useEffect(() => {
    if (rust || !socket || !ready || !serverUserId) return;
    let live = true;
    let made: MlsSession | null = null;
    let stopWaiting = () => {};

    void (async () => {
      await retiring.get(host);
      const scope = await dmScopeFor(host);
      const storeScope = identityScopeFor(host);
      if (!live) return;

      // Version 1 needs no archive, so DMs that don't need MLS go on while it opens or if it won't.
      const modeOnly = createModeOnlySource({
        socket: socket as unknown as SessionSocket,
        storeScope,
        dmScope: scope,
        serverUserId,
        capability,
        getAccessToken,
        seen: seenOnMlsFor(scope),
      });
      publishMlsSource(host, modeOnly);
      if (!capability) return;

      const waiting = whenArchiveOpens();
      stopWaiting = waiting.stop;
      const archive = await waiting.archive;
      if (await stillRemovedHere(storeScope, archive)) {
        if (live) publishMlsSource(host, removedSource(modeOnly));
        return;
      }
      const ownPersonKey = await ownPersonPublicKey(scope);
      if (!live) return;

      made = createMlsSession({
        socket: socket as unknown as SessionSocket,
        storeScope,
        dmScope: scope,
        serverUserId,
        capability,
        getAccessToken,
        fetchUpload: fetchUploadFrom(host),
        messages: archive.messages,
        store: archive.mlsState(storeScope),
        pinStore: peerPinStore,
        seen: seenOnMlsFor(scope),
        ownPersonKey,
        newDevice: () => newMlsDevice(scope, DEVICE_NAME),
        senderName: () => senderNameRef.current,
        onDelivered,
        onDeviceRemoved: () => {
          void markRemovedHere(storeScope).then(() => setRemovals((n) => n + 1));
        },
        onArchived: (archived) => noteArchived(host, archived),
        onOwnDevicesChanged: () => {
          if (made) void checkOwnDevices(ownDevicesCheck(host, storeScope, made, onNewOwnDevice));
        },
        proved: () => waitForProof(`https://${host}`),
      });
      publishMlsSource(host, made);
      setDmScope(scope);
      setSession(made);
    })().catch((e: unknown) => console.warn("[MLS] Couldn't open:", e));

    return () => {
      live = false;
      stopWaiting();
      setSession(null);
      publishMlsSource(host, null);
      if (made) retiring.set(host, made.dispose());
    };
    // A stable ref-backed callback; naming it here would recreate the session on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, rust, socket, ready, serverUserId, capability, getAccessToken, archiveEpoch, removals]);

  // Every connect, so a phone waiting for your key asks again after a reconnect.
  useEffect(() => (socket && online ? approveAsksOn(socket, host, getAccessToken) : undefined), [socket, online, host, getAccessToken]);

  useEffect(() => {
    if (!socket || !online || !session || !dmScope || !serverUserId || !session.capability) return;
    let live = true;

    // Pins first: a Welcome from somebody whose person key isn't pinned is thrown away.
    let pinnedOnce: () => void = () => {};
    const pinned = new Promise<void>((resolve) => {
      pinnedOnce = resolve;
      setTimeout(resolve, MEMBERS_WAIT_MS);
    });
    // Your account's key here isn't this phone's (GRYT-1868): it links instead of registering.
    let otherIdentity = false;
    const listed = (members: Member[]) => {
      if (!Array.isArray(members)) return;
      void evaluateMobileMemberKeys({ host, members, myServerUserId: serverUserId })
        .then((states) => {
          const mine = states[serverUserId];
          otherIdentity = !!(mine?.ownKeyRewritten || mine?.ownPersonKeyRewritten);
        })
        .catch(() => undefined)
        .then(() => pinnedOnce());
    };
    socket.on("members:list", listed);
    socket.emit("members:fetch");

    void (async () => {
      const accessToken = await getAccessToken();
      if (!live || !accessToken) return;
      socket.emit("dm:list", { accessToken });
      await pinned;
      if (!live) return;
      const archive = await openLocalArchive();
      // This phone has the account key, so the server takes it from us directly, with no notice.
      if (otherIdentity && (await publishDmKey(socket, host, { asAccount: true, serverUserId }))) otherIdentity = false;
      if (otherIdentity) {
        // Registered before this rule: it keeps the DMs it's in. Never registered: it waits to be linked.
        const registered = (await archive.mlsState(session.storeScope).loadDevice()) !== null;
        publishMlsSource(host, otherIdentitySource(session, registered));
        if (!registered) return;
      } else {
        publishMlsSource(host, session);
        // An id this phone won't sign for stops the publish, never the session: DMs still open.
        const binding = await personKeyBindingFor(dmScope, serverUserId).catch((e: unknown) => {
          if (sayIfIdRefused(host, e)) return null;
          throw e;
        });
        if (binding) await publishPersonKey(socket, accessToken, binding);
      }
      // Never holds up the start: a device left behind is tried again on the next connect.
      await retireOldDevices(session, archive).catch((e: unknown) => console.warn("[MLS] Retiring old devices failed:", e));
      if (!live) return;
      await session.start();
      if (live) void checkOwnDevices(ownDevicesCheck(host, session.storeScope, session, onNewOwnDevice));
    })().catch((e: unknown) => console.warn("[MLS] Couldn't start:", e));

    return () => {
      live = false;
      socket.off("members:list", listed);
    };
  }, [host, socket, online, session, dmScope, serverUserId, getAccessToken]);
}
