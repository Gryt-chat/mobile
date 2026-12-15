import { router } from "expo-router";
import type { PairingEmoji } from "@gryt/crypto";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Alert, Button, Progress, Spinner, Text, useTheme } from "@gryt/ui-native";
import { CaretLeftIcon } from "phosphor-react-native/src/icons/CaretLeft";
import { CheckCircleIcon } from "phosphor-react-native/src/icons/CheckCircle";

import type { HistoryProgress } from "@gryt/core";

import { useGrytAccount } from "../account/AccountProvider";
import { openLocalArchive } from "../archive/localArchive";
import type { ArchivedMessage } from "../archive/messageArchive";
import { DEFAULT_IDENTITY_URL, normalizeAuthUrl } from "../account/authServer";
import { openRustSession } from "../../modules/rust-core";
import { rustCoreOnNow } from "../connection/rustCoreSwitch";
import { rustDeviceOn } from "../mls/rustMls";
import { normalizeHost } from "../servers/address";
import { useServers } from "../servers/store";
import { commitLink } from "./commit";
import { PHONE_DEVICE_INFO } from "./deviceInfo";
import { openHistory } from "./historyServer";
import { historySinkInto } from "./historySink";
import { mlsDeviceOn, phoneLinkStores } from "./linkStores";
import { createPhoneNewDevice, type PhoneNewDevice, type PhoneNewDeviceState } from "./newDevice";
import {
  gettingHistoryText,
  gotHistoryLines,
  historyStaysThere,
  newDeviceEndText,
  renewedText,
  REPLACES_IDENTITY,
  SCAN_THIS,
} from "./newDeviceWords";
import { createPairingOidc } from "./oidc";
import { LinkSteps } from "./LinkSteps";
import { newDeviceSteps } from "./linkStepsModel";
import { QrCode } from "./QrCode";
import { createRustNewDevice } from "./rustPairing";
import { pairingFetch, phoneRelay } from "./relay";
import { useHoldPushAsk } from "../notify/pushAskHold";
import { returnToTabs } from "../shell/returnToTabs";

/**
 * Link this phone from a device you already use (GRYT-1484): show a QR and a code, compare
 * the emoji, then take the seed, the servers and the account. Nothing is kept until the end.
 */
export function LinkFromDeviceScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { link, state, restart } = useLink();
  useHoldPushAsk();

  return (
    <View style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <View
        style={{
          paddingTop: insets.top + theme.space(1),
          paddingBottom: theme.space(2),
          paddingHorizontal: theme.space(2),
          flexDirection: "row",
          alignItems: "center",
          gap: theme.space(2),
          borderBottomWidth: 1,
          borderColor: theme.color.border,
          backgroundColor: theme.color.surface,
        }}
      >
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={8}
          style={({ pressed }) => ({
            width: 40,
            height: 40,
            borderRadius: theme.radius.full,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? theme.color.surfaceHover : theme.color.surfaceRaised,
          })}
        >
          <CaretLeftIcon size={20} color={theme.color.text} weight="bold" />
        </Pressable>
        <Text style={{ color: theme.color.text, fontSize: 18, fontWeight: "700" }}>Link this device</Text>
      </View>

      <ScrollView contentContainerStyle={{ padding: theme.space(4), paddingBottom: insets.bottom + theme.space(6), gap: theme.space(5) }}>
        <Step link={link} state={state} restart={restart} />
      </ScrollView>
    </View>
  );
}

/** One link per attempt. Leaving the screen cancels one that hasn't written anything yet. */
function useLink() {
  const account = useGrytAccount();
  const servers = useServers();
  const react = useRef({ adoptTokens: account.adoptTokens, join: servers.join, recordNickname: servers.recordNickname });
  react.current = { adoptTokens: account.adoptTokens, join: servers.join, recordNickname: servers.recordNickname };

  const make = (): PhoneNewDevice => {
    const { origin, relay } = phoneRelay();
    const own = normalizeAuthUrl(origin) !== DEFAULT_IDENTITY_URL;
    const commit: Parameters<typeof createPhoneNewDevice>[0]["commit"] = (envelope, tokens) =>
      commitLink(
        envelope,
        tokens,
        phoneLinkStores({
          adoptTokens: (t) => react.current.adoptTokens(t),
          join: (host, info) => react.current.join(host, info),
          recordNickname: (host, nickname) => react.current.recordNickname(host, nickname),
        }),
      );
    if (rustCoreOnNow()) {
      const deviceOn = (host: string, signal: AbortSignal) => rustDeviceOn(normalizeHost(host), signal);
      const keepHistory = async (messages: ArchivedMessage[]) => (await openLocalArchive()).messages.put(messages);
      return createRustNewDevice({ relayOrigin: origin, ownRelay: own, device: PHONE_DEVICE_INFO, commit, deviceOn, keepHistory, open: openRustSession });
    }
    return createPhoneNewDevice({
      relay,
      relayOrigin: own ? origin : undefined,
      device: PHONE_DEVICE_INFO,
      oidc: createPairingOidc(pairingFetch),
      commit,
      deviceOn: mlsDeviceOn,
      // A failure here ends the link as history_failed; the keys and servers are already kept.
      history: historySinkInto(async (messages) => (await openLocalArchive()).messages.put(messages)),
      historyStore: openHistory(),
    });
  };

  const [link, setLink] = useState(make);
  const [state, setState] = useState<PhoneNewDeviceState>(link.state);

  useEffect(() => {
    setState(link.state);
    const unsubscribe = link.subscribe(setState);
    if (link.state.pairing.phase === "idle") link.start();
    return () => {
      unsubscribe();
      if (!link.state.committed && link.state.pairing.phase !== "ended") void link.cancel();
    };
  }, [link]);

  return { link, state, restart: () => setLink(make()) };
}

function Step({ link, state, restart }: { link: PhoneNewDevice; state: PhoneNewDeviceState; restart: () => void }) {
  const pairing = state.pairing;

  if (state.committed) {
    if (pairing.phase === "joining" || (pairing.phase === "linked" && !state.history?.complete)) {
      return <NewDeviceSteps state={state} />;
    }
    const from = "from" in pairing ? pairing.from : null;
    const failed = pairing.phase === "ended" && pairing.reason === "history_failed";
    return (
      <Linked
        from={from}
        history={state.history}
        receiving={pairing.phase === "linked"}
        failed={failed}
        leftBehind={state.historyLeftBehind}
      />
    );
  }

  switch (pairing.phase) {
    case "idle":
    case "opening":
      return <Busy title="Getting a code…" />;
    case "showing":
      return <Showing qr={pairing.qr} code={pairing.code} renewed={renewedText(pairing.renewed)} cancel={() => void link.cancel()} />;
    case "comparing":
      return <Comparing emoji={pairing.emoji} matched={pairing.matched} link={link} />;
    case "signing_in":
      return <NewDeviceSteps state={state} />;
    case "ended":
      return <Ended text={newDeviceEndText(pairing.reason)} restart={restart} />;
    default:
      return null;
  }
}

/** From Approve until the history is in, so the phone never sits on one spinner. */
function NewDeviceSteps({ state }: { state: PhoneNewDeviceState }) {
  const signedIn = useRef(false);
  if (state.pairing.phase === "signing_in") signedIn.current = true;
  return <LinkSteps title="Linking this phone" steps={newDeviceSteps(state.pairing, state.joined, state.history, signedIn.current)} />;
}

function Showing({ qr, code, renewed, cancel }: { qr: string; code: string; renewed: string | null; cancel: () => void }) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const { servers } = useServers();
  const size = Math.min(width - theme.space(8), 320);

  return (
    <View style={{ gap: theme.space(4) }}>
      <Paragraph>{SCAN_THIS}</Paragraph>
      <View style={{ alignItems: "center" }}>
        <View style={{ padding: theme.space(2), borderRadius: theme.radius.lg, backgroundColor: "#ffffff" }}>
          <QrCode value={qr} size={size} label="Code to scan from your other device" />
        </View>
      </View>
      <View style={{ alignItems: "center", gap: theme.space(1) }}>
        <Paragraph>Or type this code there:</Paragraph>
        <Text
          selectable
          accessibilityLabel={`Code ${code.split("").join(" ")}`}
          style={{ color: theme.color.text, fontSize: 28, letterSpacing: 2, ...theme.font("700", { mono: true }) }}
        >
          {code}
        </Text>
      </View>
      {renewed ? <Paragraph>{renewed}</Paragraph> : null}
      {servers.length > 0 ? <Alert severity="warning">{REPLACES_IDENTITY}</Alert> : null}
      <Button tone="ghost" onPress={cancel}>
        Cancel
      </Button>
    </View>
  );
}

function Comparing({ emoji, matched, link }: { emoji: readonly PairingEmoji[]; matched: boolean; link: PhoneNewDevice }) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space(4) }}>
      <Paragraph>If your other device shows the same four, tap They match here and Approve there.</Paragraph>
      <View
        accessible
        accessibilityLabel={`Emoji: ${emoji.map((e) => e.name).join(", ")}`}
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          padding: theme.space(3),
          borderRadius: theme.radius.lg,
          backgroundColor: theme.color.surfaceRaised,
        }}
      >
        {emoji.map((e, i) => (
          <View key={i} style={{ flex: 1, alignItems: "center", gap: theme.space(1) }}>
            <Text style={{ fontSize: 40, lineHeight: 48 }}>{e.emoji}</Text>
            <Text style={{ color: theme.color.muted, fontSize: 13 }}>{e.name}</Text>
          </View>
        ))}
      </View>
      {matched ? <Paragraph>Waiting for your other device…</Paragraph> : null}
      <View style={{ gap: theme.space(2) }}>
        {matched ? null : <Button onPress={() => link.match()}>They match</Button>}
        <Button tone="neutral" onPress={() => void link.mismatch()}>
          They don't match
        </Button>
        <Button tone="ghost" onPress={() => void link.cancel()}>
          Cancel
        </Button>
      </View>
    </View>
  );
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

function Linked({
  from,
  history,
  receiving,
  failed,
  leftBehind,
}: {
  from: string | null;
  history: HistoryProgress | null;
  receiving: boolean;
  failed: boolean;
  leftBehind: boolean;
}) {
  const theme = useTheme();
  const getting = receiving && history && !history.complete;
  return (
    <View style={{ gap: theme.space(4), alignItems: "center" }}>
      <CheckCircleIcon size={48} color={theme.color.success} weight="fill" />
      <Text style={{ color: theme.color.text, fontSize: 17, fontWeight: "600", textAlign: "center" }}>
        {from ? `Linked from ${from}.` : "This phone is linked."}
      </Text>
      {failed ? <Alert severity="warning">{newDeviceEndText("history_failed")}</Alert> : null}
      {leftBehind ? <Paragraph>{historyStaysThere(from ?? "your other device")}</Paragraph> : null}
      {getting ? (
        <View style={{ alignSelf: "stretch", gap: theme.space(2) }}>
          <Progress value={history.total ? Math.min(100, (history.messages / history.total) * 100) : undefined} />
          <Paragraph>{gettingHistoryText(history)}</Paragraph>
        </View>
      ) : null}
      {!getting && !failed && history ? gotHistoryLines(history, day).map((line) => <Paragraph key={line}>{line}</Paragraph>) : null}
      <Button onPress={() => returnToTabs()}>Done</Button>
    </View>
  );
}

function Ended({ text, restart }: { text: string | null; restart: () => void }) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space(3) }}>
      {text ? <Alert severity="error">{text}</Alert> : <Paragraph>Nothing was kept.</Paragraph>}
      <Button onPress={restart}>Try again</Button>
      <Button tone="ghost" onPress={() => router.back()}>
        Close
      </Button>
    </View>
  );
}

function Busy({ title, value }: { title: string; value?: number }) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space(3), alignItems: "center", paddingVertical: theme.space(6) }}>
      {value === undefined ? <Spinner size="large" /> : <Progress value={value} style={{ alignSelf: "stretch" }} />}
      <Paragraph>{title}</Paragraph>
    </View>
  );
}

function Paragraph({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return <Text style={{ color: theme.color.muted, fontSize: 15, lineHeight: 21, textAlign: "center" }}>{children}</Text>;
}
