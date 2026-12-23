# Releasing Bismuth

A release is a git tag `v<version>` pushed to GitHub. A workflow builds Bismuth for macOS (Apple silicon and Intel), Linux and Windows, signs the update files, tests the installers and the updater on every system, and leaves a draft GitHub release that a person publishes. This page is for the maintainer who cuts a release; what a downloader sees is in [Install and run](../overview/install.md#download-bismuth), and what an installed copy does with a published release is in [Self-update](../overview/self-update.md).

```bash
bun scripts/release/version.ts --set 0.2.0   # edit every file that carries the version
git commit -am "version 0.2.0"               # merge it to main
git tag v0.2.0 && git push origin v0.2.0     # the push starts the release workflow
```

## Cut a release

1. Run `bun scripts/release/version.ts --set <x.y.z>`. It rewrites the version in every manifest and lockfile that carries it and prints the version; with no flag it only prints, and exits 1 naming each file when they disagree.
2. Commit the change and get it onto `main`. The workflow refuses a tag whose commit is not an ancestor of `origin/main`.
3. Tag the commit `v<x.y.z>` and push the tag. A tag that does not match the files' version fails the build's version step with the command that fixes it (`bun scripts/release/version.ts --tag v<x.y.z>` runs the same check).
4. Wait for the `release` workflow in the repository's Actions tab to finish.
5. Open the draft release under `github.com/michaelslain/bismuth/releases`, read the notes and the asset list, and publish it. Nothing in the workflow publishes.

Publishing makes the release the newest one, which is what installed copies check. A draft is invisible to them, and so is a prerelease: the manifest address serves only the newest published, non-prerelease release.

## The Homebrew cask

The Homebrew cask is `Casks/bismuth.rb` in the [michaelslain/homebrew-tap](https://github.com/michaelslain/homebrew-tap) repository, and it needs no change for a release. It downloads `releases/latest/download/Bismuth_macos_<arm64|intel>.dmg`: the `release` job uploads each Mac dmg a second time under that version-less name, so publishing a release is what moves `brew install` to it. A draft or a prerelease is not `latest`, so the cask keeps serving the newest published release.

## Try the workflow without releasing

Pushing a branch named `build-test/<anything>`, or running the workflow by hand from the Actions tab, runs the same builds, smoke tests, signing and update tests and uploads everything as workflow artifacts. It creates no release and needs no tag. A manual run on a branch whose version has no matching tag is the way to check a change to the build.

## What each job does

| Job | Runs on | What it does |
|---|---|---|
| `build` | macOS Apple silicon, macOS Intel, Linux, Windows | Checks the version, builds the app with `BISMUTH_RELEASE_VERSION` set, collects the files under the release names, runs the smoke test, and makes a higher-version copy of the update file for the update test |
| `sign` | Linux | Signs each update file with the update key, writes `latest.json` and `SHA256SUMS`; the only job that sees the update key |
| `update-test` | the same four systems | Installs the built app, offers it a signed higher version and waits for the install to hold it |
| `release` | Linux, tags only | Creates the draft release with every signed file and notes that carry the first-open steps |

A release has these files, with `<v>` the version: `Bismuth_<v>_macos_arm64.dmg`, `Bismuth_<v>_macos_intel.dmg`, `Bismuth_<v>_linux_x64.AppImage`, `Bismuth_<v>_linux_x64.deb`, `Bismuth_<v>_windows_x64_setup.exe`, the update file of each system with a `.sig` beside it (`.app.tar.gz` for each Mac, the AppImage, the setup exe), `SHA256SUMS`, `latest.json`, and a copy of each Mac dmg named without the version (`Bismuth_macos_arm64.dmg`, `Bismuth_macos_intel.dmg`) for the Homebrew cask.

## Secrets

The workflow reads four repository secrets. A name below is all this page records; the values live with the maintainer.

| Secret | Used by | What it is for |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | `sign` only | The key that signs every update file |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `sign` only | The password of that key |
| `MAC_CERTIFICATE_P12` | the two macOS `build` runners | A code-signing certificate named `Bismuth Release Signing`, base64-encoded, so every release keeps one macOS code identity and installed copies keep their folder permissions (see [macOS folder permissions](../overview/install.md#macos-folder-permissions-surviving-updates)) |
| `MAC_CERTIFICATE_PASSWORD` | the two macOS `build` runners | The password of that certificate |

The certificate gives the app a stable identity. It is not an Apple Developer ID and the app is not notarized, which is why macOS asks before the first open.

## What the tests prove

The smoke test runs after each build, against the finished installer and not against the build folder. It opens the bundle (the mounted dmg on macOS, the AppImage on Linux, the setup exe silently installed to a scratch folder on Windows), starts the bundled backend on a scratch vault and home, and checks that:

- the backend answers and lists the vault's notes
- the graph links two notes
- a note written into a subfolder lands on disk and reads back
- a terminal tab runs a command and echoes its output
- the bundled embedding library loads (skipped on Intel Macs, where that library has no build)
- the bundled `bismuth --help` runs
- the app window stays up for 15 seconds

The update test proves the real updater, not a copy of it. The build job makes a copy of the update file under version `999.0.0`; the sign job signs it with the real key; the update test installs the built app into a scratch folder, serves a manifest for that file from localhost, runs the update through the backend's own routes, and waits until the install holds the new build. The signature check is the shipped one, so a bad or mismatched signature fails the run. The proof differs per system because the update file differs: on macOS it reads the new version out of the installed app, for the AppImage it compares hashes, and on Windows it sees the setup exe rewrite the uninstaller. A shipped build refuses a `999.0.0` update unless the test's manifest override is set, so the test file cannot update a real install. The test files travel in their own artifact and the `release` job never downloads them.

## Run the smoke test locally

Build the app for your machine, collect the bundle under the release names, and point the smoke test at it:

```bash
cd app && bun run tauri build && cd ..
bun scripts/release/collect.ts --out release-out
bun scripts/release/smoke.ts --dir release-out
```

`--no-app` skips starting the app window. `--app <Bismuth.app>` tests a built macOS app directly, and `--sidecar <bismuth-core-…> --resources <dir>` tests the parts before a bundle exists. The run exits 1 and names each failed check; it touches only scratch folders and a scratch home. On macOS it mounts the dmg read-only and unmounts it at the end; on Windows it runs the setup exe silently into a scratch folder.

## Failure modes

- If `TAURI_SIGNING_PRIVATE_KEY` is missing, the builds still pass, but the `sign` job only warns, and no update test, no `latest.json` and no release follows. The run stays green with no release. Check the run's `sign` job for the warning before assuming a tag released.
- If the macOS certificate secret is missing, the Mac builds are signed ad hoc. Their code identity then changes on every release, and macOS asks installed users for folder permissions again.
- If an update test fails, no release is created for that tag. Fix the cause, delete the tag on the remote and push it again, or release a higher version.
- If a published release has a broken asset, set it back to draft or delete it: `latest.json` is read from the newest published release, so installed copies follow whatever is newest.
- If the update key is lost, no new update can be signed that installed copies accept. Every copy carries the matching public key and checks each download against it; nothing, not even an environment variable, replaces it. People must download and install a build with a new public key by hand, and only copies installed from it update themselves afterwards.

## How it works

The workflow lives in `.github/workflows/release.yml`. The version, the asset names and the platform keys are single tables read by every script: `scripts/release/version.ts` lists the files that hold the version, and `scripts/release/assets.ts` holds the names and the `latest.json` platform keys (`darwin-aarch64`, `darwin-x86_64`, `linux-x86_64`, `windows-x86_64`). `scripts/release/collect.ts` copies each system's Tauri bundles under those names, and on macOS archives the `.app` into the `.app.tar.gz` the updater downloads.

The Windows build job first runs the note-write lock and Codex retry tests, and stops if one fails.

A release build sets `BISMUTH_RELEASE_VERSION`, and `app/scripts/build-bismuth-tools.ts` then writes `build-origin.json` as `{ kind: "release", version, sha, builtAt }` with no repository path, which is what makes the running app update from GitHub Releases instead of git. A build from source writes a repository path and keeps updating through git. A mismatch between that variable and the tree's version fails the build before the long compiles.

Signing is Tauri's `tauri signer sign` (minisign), run in the `sign` job after `bun install --ignore-scripts`, so no project script runs where the key is. `scripts/release/manifest.ts` then writes `latest.json` and `SHA256SUMS` and fails, naming the fix, when an update file has no `.sig`, a system's update file is missing, or the files come from different versions. The updater reads `https://github.com/michaelslain/bismuth/releases/latest/download/latest.json` and verifies each download against the public key compiled into `core/src/releaseUpdate.ts` before it installs a byte.

On Linux the build sets `NO_STRIP` and a `PATCHELF` wrapper (`scripts/release/patchelfGuard.sh`), because linuxdeploy corrupts a Bun-compiled executable; `scripts/release/repairAppImage.ts` then compares every binary inside the AppImage with the staged one and restores any that differ.

`scripts/release/workflow.test.ts` pins the workflow's rules: actions pinned by commit, values reaching scripts only through `env:`, and the update key and the Mac certificate named only in the jobs that need them.

Source: `.github/workflows/release.yml`, `scripts/release/cask.test.ts`, `scripts/release/version.ts`, `scripts/release/assets.ts`, `scripts/release/collect.ts`, `scripts/release/manifest.ts`, `scripts/release/smoke.ts`, `scripts/release/updateSmoke.ts`, `scripts/release/repairAppImage.ts`, `scripts/release/patchelfGuard.sh`, `scripts/release/workflow.test.ts`, `app/scripts/build-bismuth-tools.ts`, `core/src/releaseUpdate.ts`
