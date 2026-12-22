#!/usr/bin/env bash
# The bench as the workflow runs it, from apps/desktop. With BEFORE set to a git ref, the same bench runs twice on
# this one machine: first with the computer-use code of that ref (results/before-<platform>.json), then with this
# commit's (results/after-<platform>.json). Runners differ by a third in speed, so a comparison needs one machine.
# With DRIVER_LIBS set, this commit's run uses the Cua driver built from source (see own_driver).
set -u
# the bridge's tools and their descriptions are part of what a bot gets: a real model (--model) reads each version's own
code_paths=(src/main/core/services ../../native/appubot-helper ../../packages/mcp-bridge/src)
helper() { if [ "$(uname)" = Darwin ]; then (cd ../../native/appubot-helper && swift build -c release -q); fi; }
bench() { pnpm exec tsx bench/computer/run.mts "$1" --n "$RUNS" $MORE; }
# the code of one version exactly: files the other one added are gone, not left to build beside it
code_of() { git ls-files -z -- "${code_paths[@]}" | xargs -0 rm -f && git checkout "$1" -- "${code_paths[@]}"; }
# the bot's own browser on the same page and machine (results/<label>-browser-<platform>.json)
browser() { pnpm exec tsx bench/browser/run.mts "$1" --n "$RUNS" --sites $([[ "$MORE" == *--verbose* ]] && echo --verbose); }
# with DRIVER_LIBS (the workflow's driver: source), this commit's run uses the Cua driver library built there
# (native/cua-driver/build.sh) in place of the npm package's, as the packaged app does (scripts/cua-driver.mjs)
own_driver() {
  [ -n "${DRIVER_LIBS:-}" ] || return 0
  node -e '
    const { createRequire } = require("node:module"); const { realpathSync, rmSync, copyFileSync, existsSync } = require("node:fs"); const { dirname, join } = require("node:path");
    const p = process.platform, a = process.arch;
    const triple = { darwin: "darwin-" + a, win32: "win32-" + a + "-msvc", linux: "linux-" + a + "-gnu" }[p];
    const lib = { darwin: "libcua_driver_sdk.dylib", win32: "cua_driver_sdk.dll", linux: "libcua_driver_sdk.so" }[p];
    const npm = join(dirname(createRequire(realpathSync("node_modules/@trycua/cua-driver/package.json")).resolve("@trycua/cua-driver-" + triple + "/package.json")), lib);
    const built = join(process.argv[1], triple, lib);
    if (!existsSync(built)) throw new Error("no driver built from source at " + built);
    rmSync(npm); copyFileSync(built, npm);
    console.log("Cua driver built from source: " + built + " in place of " + npm);' "$DRIVER_LIBS"
}
if [ -z "${BEFORE:-}" ]; then own_driver || exit 1; bench "$LABEL"; first=$?; browser "$LABEL"; exit $(( first || $? )); fi
code_of "$BEFORE" && helper || exit 1
bench before; first=$?
code_of HEAD && helper && own_driver || exit 1
bench after; second=$?
exit $(( first || second ))
