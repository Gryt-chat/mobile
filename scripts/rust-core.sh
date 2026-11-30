#!/usr/bin/env bash
# Builds the Rust core from a client-rs checkout into modules/rust-core. Usage: GRYT_CLIENT_RS=<checkout> scripts/rust-core.sh [ios|android]
set -euo pipefail
rs="${GRYT_CLIENT_RS:?set GRYT_CLIENT_RS to a client-rs checkout}"
mod="$(cd "$(dirname "$0")/../modules/rust-core" && pwd)"
want="${1:-all}"
# The app's own @gryt/voice sources: iOS links the pod and the core into one binary, so two engine versions would clash.
export GRYT_VOICE_SRC="${GRYT_VOICE_SRC:-$(cd "$mod/../.." && pwd)/node_modules/@gryt/voice}"

if [[ "$want" != android ]]; then
  sh "$rs/apple/build-xcframework.sh"
  rm -rf "$mod/ios/GrytFFI.xcframework"
  cp -R "$rs/apple/build/GrytFFI.xcframework" "$mod/ios/"
fi

if [[ "$want" != ios ]]; then
  (cd "$rs/android" && ./gradlew -q :core:assembleRelease)
  aar="$(mktemp -d)"
  unzip -q "$rs/android/core/build/outputs/aar/core-release.aar" -d "$aar"
  mkdir -p "$mod/android/libs"
  cp "$aar/classes.jar" "$mod/android/libs/gryt-core.jar"
  rm -rf "$mod/android/src/main/jniLibs"
  cp -R "$aar/jni" "$mod/android/src/main/jniLibs"
  rm -rf "$aar"
fi

echo "Rust core in $mod. Run prebuild again so the native projects pick it up."
