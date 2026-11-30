import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

import { rustCoreAvailable } from "../../modules/rust-core";
import { nativeAudio } from "../voice/config";

const KEY = "gryt:rustCore";

export const rustCoreOffered = rustCoreAvailable && (__DEV__ || nativeAudio);

let on = false;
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
      if (stored === "1" && !on) {
        on = true;
        emit();
      }
    })
    .catch(() => {});
}

export function setRustCore(next: boolean): void {
  on = next;
  emit();
  void (next ? AsyncStorage.setItem(KEY, "1") : AsyncStorage.removeItem(KEY)).catch(() => {});
}

export function useRustCoreOn(): boolean {
  return useSyncExternalStore(subscribe, () => rustCoreOffered && on);
}
