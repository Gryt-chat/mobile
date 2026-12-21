import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, type ReactNode } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import {
  GrytThemeProvider,
  OverlayInsetsProvider,
  useTheme,
  SheetProvider,
  ToastProvider,
  TooltipProvider,
} from "@gryt/ui-native";

import { AddServerSheet } from "../src/servers/AddServerSheet";
import { takePendingInvite } from "../src/servers/pendingInvite";
import { AccountProvider, useGrytAccount } from "../src/account/AccountProvider";
import { AppearanceProvider, useAppearance } from "../src/preferences/appearance";
import { DeviceProfileProvider } from "../src/profile/deviceProfile";
import { ServersProvider } from "../src/servers/store";
import { LeaveOnSignOut } from "../src/account/LeaveOnSignOut";
import { SignInApproval } from "../src/account/SignInApproval";
import { RecentsProvider } from "../src/share/RecentsProvider";
import { ShellProvider, useShell } from "../src/shell/ShellContext";
import { PushTaps } from "../src/notify/PushTaps";
import { Welcome, WelcomeProvider } from "../src/shell/Welcome";
import { TermsPrompt } from "../src/terms/TermsPrompt";
import { ActionSheetHost } from "../src/ui/actionSheet";
import { FONT_ASSETS, GRYT_FONTS } from "../src/ui/fonts";
import { useSideStrip } from "../src/shell/twoPane";
import { useFoldPane, useSheetInsets } from "../src/shell/useFold";
import { SCREEN_SLIDE } from "../src/shell/screenFade";
import { CloudServerSync } from "../src/servers/CloudServerSync";
import { WindowFade } from "../src/shell/WindowFade";

/**
 * The providers, plus a Stack around the tabs, rendered unconditionally or an invite has
 * nothing to match. `GestureHandlerRootView` outermost; `ExpoRoot` mounts the safe area.
 */
export default function RootLayout() {
  /**
   * Atkinson Hyperlegible, before anything draws: every line changes width when the
   * family lands. `error` is treated as loaded — the system font beats no app.
   */
  const [loaded, error] = useFonts(FONT_ASSETS);
  if (!loaded && !error) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* Above every provider, including the two that paint. What it holds is
          about this phone rather than about a server or an account — how
          messages are drawn, whether Gryt makes a noise, and which appearance
          the app is in. The last of those is why it is up here. */}
      <AppearanceProvider>
        <Themed />
      </AppearanceProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Everything below the appearance, in its own component because `useAppearance` has to
 * be called under its own provider. Held back until the stored preference is read.
 */
function Themed() {
  const strip = useSideStrip();
  const foldPane = useFoldPane();
  const overlay = useSheetInsets();
  const { resolvedAppearance, ready, themeOptions, dmTokens } = useAppearance();
  if (!ready) return null;

  const light = resolvedAppearance === "light";

  return (
    <ThemeProvider value={light ? DefaultTheme : DarkTheme}>
      {/* The faces go to the provider, not just to `useFonts`. Registering
          them is what makes the names resolvable; handing them here is what
          makes every `Text` the library draws use one — a Button label and
          the text beside it were in different fonts until this line. */}
      {/* `color`/`radius` are the picked theme's, undefined for Gryt's own. */}
      <GrytThemeProvider
        appearance={resolvedAppearance}
        color={dmTokens ? { ...themeOptions?.color, ...dmTokens } : themeOptions?.color}
        radius={themeOptions?.radius}
        fonts={GRYT_FONTS}
      >
        <OverlayInsetsProvider value={overlay}>
        <TooltipProvider>
          <ToastProvider>
            <AccountProvider>
            {/* Above the servers, because it is not about one. The name and
                picture here belong to the phone: they are what a join
                carries, and what the You page shows when you are in no
                server at all. GRYT-498. */}
            <DeviceProfileProvider>
            {/* Above `SheetProvider` on purpose. A Sheet renders its content
                through `@gorhom/portal`, which puts it where the *host* is
                rather than where it was written, and the host is
                `SheetProvider` — so anything provided below that point does
                not exist inside a sheet. The You sheet reads this outside and
                passes it down, which is the convention there, but a provider
                that has to be above the portal host should be above it. */}
            <SheetProvider>
              {/* Above the shell, so anything below can ask a question, and
                  *inside* everything that provides a theme — the Android
                  implementation is drawn by this app rather than by UIKit.

                  Deliberately not below `ShellProvider`: the switcher drawer
                  lives there and is a React Native `Modal`, and a sheet
                  rendered inside one is a sheet that closes with it. */}
              <ActionSheetHost>
              <ServersProvider>
                {/* Draws nothing. Leaves the servers that belonged to the
                    account when somebody signs out of it — here rather than
                    inside `signOut`, so it covers every route to signing out
                    including the auth-server change. GRYT-572. */}
                <LeaveOnSignOut />
                <CloudServerSync />
                <SignInApproval />
                {/* Inside the server list, because it prunes itself against
                    it — a recent channel on a server you have left is a row
                    that cannot be tapped. Above the shell, because the share
                    picker reads it and so does the channel screen that
                    records it. */}
                <RecentsProvider>
                <WelcomeProvider>
                <ShellProvider>
                  {/* The bar's own glyphs, so they are dark on a light app
                      and light on a dark one. `style` names the content
                      rather than the background, which is why this reads
                      backwards. */}
                  <StatusBar style={light ? "dark" : "light"} />
                  <PushTaps />
                  {/*
                    The navigator and the sheet are siblings, and the wrapper
                    is what gives them a box to be siblings in. Without a
                    flex: 1 parent the sheet is laid out in a zero-height slot
                    and anchors to it — it draws part-way down the screen with
                    the content showing through, which reads as a sheet
                    entering from the top. Same shape as the bug in GRYT-396,
                    a layer up.
                  */}
                  <View style={{ flex: 1 }}>
                    {/* `dev` overrides the slide below, because a modal that appears without
                        sliding up reads as a glitch rather than as a sheet. */}
                    <WindowFade>
                    <NavBackground base={light ? DefaultTheme : DarkTheme}>
                    <Stack screenOptions={{ headerShown: false, ...SCREEN_SLIDE, contentStyle: { paddingRight: strip, paddingLeft: foldPane?.left ?? 0 } }}>
                      <Stack.Screen name="index" />
                      <Stack.Screen name="invite" />
                      <Stack.Screen name="share" />
                      <Stack.Screen name="identity" />
                      <Stack.Screen name="account" />
                      <Stack.Screen name="preferences" />
                      <Stack.Screen name="appearance-theme" />
                      <Stack.Screen name="appearance-theme-editor" />
                      <Stack.Screen name="auth-server" />
                      <Stack.Screen name="report" />
                      <Stack.Screen name="discovery" />
                      <Stack.Screen name="(tabs)" options={{ contentStyle: { paddingRight: 0, paddingLeft: 0 } }} />
                      <Stack.Screen
                        name="dev"
                        options={{
                          presentation: "modal",
                          headerShown: true,
                          title: "Components",
                          animation: "default",
                        }}
                      />
                    </Stack>
                    </NavBackground>
                    </WindowFade>
                    {/* Above the navigator, so it covers whatever is under
                        it and survives the redirect from `index` to the
                        tabs. */}
                    <GlobalAddServerSheet />
                    <TermsPrompt />
                    {/* Last, so it is over the add-server sheet too: the
                        greeting is the first thing, and somebody landing on
                        a cold start should read it before being asked to
                        join anything. */}
                    <Welcome />
                  </View>
                </ShellProvider>
                </WelcomeProvider>
                </RecentsProvider>
              </ServersProvider>
              </ActionSheetHost>
            </SheetProvider>
            </DeviceProfileProvider>
            </AccountProvider>
          </ToastProvider>
        </TooltipProvider>
        </OverlayInsetsProvider>
      </GrytThemeProvider>
    </ThemeProvider>
  );
}

const CORNER_INSET = 14;

/** The side strip shows the navigator's background, so it has to be the app's. */
function NavBackground({ base, children }: { base: typeof DefaultTheme; children: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const strip = useSideStrip();
  return (
    <ThemeProvider value={{ ...base, colors: { ...base.colors, background: theme.color.bg } }}>
      {/* With the side strip iOS reports no top inset, which puts headers in the rounded corner. */}
      <SafeAreaInsetsContext.Provider value={strip > 0 ? { ...insets, top: Math.max(insets.top, CORNER_INSET) } : insets}>
        {children}
      </SafeAreaInsetsContext.Provider>
    </ThemeProvider>
  );
}

function GlobalAddServerSheet() {
  const { addServerOpen, setAddServerOpen, invite, setInvite } = useShell();
  const { state } = useGrytAccount();
  const signedIn = state.status === "signedIn";

  /* Back to the invite that sent somebody off to sign in, when the sign-in replaced the
   * app on the way. Read once the account is back; a sheet still up needs no reopening. */
  const openRef = useRef(addServerOpen);
  openRef.current = addServerOpen;
  useEffect(() => {
    if (!signedIn) return;
    void takePendingInvite().then((pending) => {
      if (!pending || openRef.current) return;
      setInvite(pending);
      setAddServerOpen(true);
    });
  }, [signedIn, setInvite, setAddServerOpen]);

  return (
    <AddServerSheet
      open={addServerOpen}
      onOpenChange={(next) => {
        setAddServerOpen(next);
        // Cleared on close so reopening it by hand does not resurrect an
        // invite that has already been dealt with.
        if (!next) setInvite(undefined);
      }}
      initialInput={invite}
    />
  );
}
