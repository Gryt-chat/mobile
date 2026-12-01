import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

import { rustCoreAvailable } from "../../modules/rust-core";
import { nativeAudio } from "../voice/config";

const KEY = "gryt:rustCore";

export const rustCoreOffered = rustCoreAvailable && (__DEV__ || nativeAudio);

let on = nativeAudio;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

if (rustCoreOffered) {
  void AsyncStorage.getItem(KEY)
    .then((stored) => {
      if ((stored === "1" || stored === "0") && (stored === "1") !== on) {
        on = stored === "1";
        emit();
      }
    })
    .catch(() => {});
}

export function setRustCore(next: boolean): void {
  on = next;
  emit();
  void AsyncStorage.setItem(KEY, next ? "1" : "0").catch(() => {});
}

export function rustCoreOnNow(): boolean {
  return rustCoreOffered && on;
}

export function useRustCoreOn(): boolean {
  return useSyncExternalStore(subscribe, () => rustCoreOffered && on);
}
