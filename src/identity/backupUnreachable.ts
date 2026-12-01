import { Alert } from "react-native";
import { router } from "expo-router";

import { youPage } from "../shell/twoPane";

let showing = false;

/** One prompt at a time, however many callers hit the unreadable backup. */
export function askAboutBackup(startNew: () => Promise<void>): void {
  if (showing) return;
  showing = true;
  const done = () => void (showing = false);
  Alert.alert(
    "We couldn't reach your backup",
    "Your Gryt identity is backed up, but we can't read it right now.",
    [
      { text: "Try again", onPress: done },
      { text: "Restore with 24 words", onPress: () => (done(), router.push(youPage("/identity"))) },
      {
        text: "Start as someone new",
        style: "destructive",
        onPress: () =>
          Alert.alert("Start as someone new?", "Your servers and DMs will see a new person.", [
            { text: "Cancel", style: "cancel", onPress: done },
            { text: "Start as someone new", style: "destructive", onPress: () => void startNew().finally(done) },
          ]),
      },
    ],
    { cancelable: false },
  );
}
