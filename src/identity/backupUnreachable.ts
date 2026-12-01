import { Alert } from "react-native";
import { router } from "expo-router";

import { youPage } from "../shell/twoPane";
import { startAsSomeoneNew } from "./seed";

const retries = new Set<() => void>();

/** One prompt at a time; every caller that hit the unreadable backup is retried when it closes. */
export function askAboutBackup(retry: () => void): void {
  retries.add(retry);
  if (retries.size > 1) return;
  const again = () => {
    const waiting = [...retries];
    retries.clear();
    waiting.forEach((r) => r());
  };
  Alert.alert(
    "We couldn't reach your backup",
    "We couldn't check for your backup right now.",
    [
      { text: "Try again", onPress: again },
      { text: "Restore with 24 words", onPress: () => (retries.clear(), router.push(youPage("/identity"))) },
      {
        text: "Start as someone new",
        style: "destructive",
        onPress: () =>
          Alert.alert(
            "Start as someone new?",
            "This phone stops using your backup and starts a new identity that gets backed up. Your servers and DMs will see a new person.",
            [
              { text: "Cancel", style: "cancel", onPress: () => retries.clear() },
              {
                text: "Start as someone new",
                style: "destructive",
                onPress: () =>
                  void startAsSomeoneNew().then(again, (e: Error) => {
                    retries.clear();
                    Alert.alert("That didn't go through", e.message);
                  }),
              },
            ],
          ),
      },
    ],
    { cancelable: false },
  );
}
