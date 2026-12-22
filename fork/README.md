# D8 Code releases

D8 Code is this fork's unofficial build of the T3 Code source code. Upstream's [TRADEMARK.md](../TRADEMARK.md) forbids publishing builds under the T3 Code name, marks, or icons, so releases are rebranded at build time.

D8 Code was called J4 Code until December 2026. The name J4 Code now belongs to [jappyjan/j4code](https://github.com/jappyjan/j4code), a personal fork of this repository.

## Two brands, one code base

[`brand.ts`](brand.ts) picks the name, ids, version tag and icons from the repository a release runs in, so both repositories hold the same files. Fork features say "D8 Code" in the source; `rebrand.ts` replaces it, like "T3 Code", with the brand's name.

[`fork-sync.yml`](../.github/workflows/fork-sync.yml) runs daily in the personal fork only: it merges this repository's `main` and releases J4 Code. Its secrets are the ones below without `CLAUDE_CODE_OAUTH_TOKEN` and `FORK_PUSH_TOKEN`, plus `SYNC_DEPLOY_KEY`, the private half of a deploy key with write access.

**Installed J4 Code copies update to D8 Code by themselves.** That depends on four things staying as they are:

- The app id `de.digimondo.j4code` and the signing certificate and keystore. macOS and Android refuse an update when they change.
- D8 Code's version is one patch higher than J4 Code's would be, because `-d8` sorts before `-j4`.
- GitHub redirects `DIGIMONDO-GmbH/j4code` here. **Never create a repository with that name again**, or the redirect ends.
- macOS renames the app to `D8 Code.app` during that one update and then fails to reopen it, so each person opens it once by hand.

## Weekly update

[`fork-update.yml`](../.github/workflows/fork-update.yml) runs every Sunday at 19:00 UTC (or `gh workflow run fork-update.yml -R DIGIMONDO-GmbH/d8code`). It runs Claude Code on [`upstream-update.md`](upstream-update.md), which merges upstream into `main`, resolves conflicts and runs the checks. If they pass, the workflow pushes `main` and starts the release.

If not, the run fails, leaves `main` as it was and sends a Pushover notification. Its summary holds the report, the transcript is an artifact, and the attempt is on the branch `upstream-update/<run id>`. Fix it there and open a pull request into `main`, or start the workflow again.

**Merge that pull request with a merge commit, never squash or rebase.** Otherwise Git doesn't know upstream was merged, and the next update brings every conflict back.

## Release

[`fork-release.yml`](../.github/workflows/fork-release.yml) skips the release when `main` has not changed since the last one (`-f force=true` overrides). `-f draft=true` keeps the release a draft to try first; publish it with `gh release edit <tag> --draft=false --latest`. Otherwise it:

1. Commits [`rebrand.ts source`](rebrand.ts) on top of `main` and pushes it as tag `vX.Y.Z-d8.<date>.<run>`. It also points the CLI's release lookup at this repository, so `t3 update`, `t3 service install` and remote server updates install D8 Code.
2. Builds the JS bundle and runs `rebrand.ts dist` on it.
3. Packages macOS arm64 and Linux x64/arm64 with upstream's `release-desktop.yml` on GitHub-hosted runners, plus the Linux `t3` CLI archives (and `SHA256SUMS`) that headless servers run. The org's free plan never gets a `macos-26` runner, and `macos-15` lacks the Xcode 26 the Apple Speech helper needs, so `rebrand.ts` drops that helper: D8 Code on macOS has no on-device dictation.
4. Re-signs the macOS zip with [`sign-macos.sh`](sign-macos.sh) on Linux (`rcodesign`), because GitHub often never assigns a second macOS runner. The dmg can't be re-signed there, so it is dropped and Mac users install from the zip.
5. Builds the mobile app (`APP_VARIANT=production`, rebranded too): an arm64 Android APK signed with the fork's key ([`build-android.sh`](build-android.sh)), and an unsigned iOS `.ipa` on `macos-26-intel` ([`build-ios.sh`](build-ios.sh)), the free Personal Team build without widgets, share extension or push.
6. Publishes the GitHub Release as latest, with a SideStore source for the iOS app ([`sidestore-source.ts`](sidestore-source.ts)). Desktop apps update from it on their own; Android updates through Obtainium (this repo's releases), iOS through SideStore (`releases/latest/download/sidestore-source.json`). A failed mobile build doesn't hold back the desktop release; the run fails and notifies. If the `.ipa` failed, SideStore keeps the previous entry.

The mobile app's in-app name is swapped by [`mobile-rebrand-babel.cjs`](mobile-rebrand-babel.cjs) after GT hashes each message, so translations keep working; the few messages GT hashes at runtime (`<T>` children, `msg("…")`) that name the product fall back to English.

GitHub often cancels the macOS job after 15 minutes without assigning a runner. [`fork-release-retry.yml`](../.github/workflows/fork-release-retry.yml) re-runs just the failed jobs when that happens (up to 12 attempts, about 3 hours) and otherwise sends the Pushover notification.

## D8 Code Nitro

D8 Code Nitro is upstream's Nitro UI client (`apps/mobile-nitro`), rebranded as a second app next to D8 Code: bundle id and applicationId `de.digimondo.j4code.nitro`, links `d8nitro://`. It has **no T3 Connect**: no sign-in, no relay environments, no agent notifications. It pairs with computers by link or QR code over the local network or Tailscale.

`rebrand.ts source` does all of it, so upstream's Nitro sources stay untouched on `main`: it renames the app and swaps the marks, blanks T3 Connect's Clerk key and relay URL, stops Clerk from starting and the account sheet from opening, and hides the sign-in, account and notification entry points. It also adds [`nitro-rebrand-bundler.ts`](nitro-rebrand-bundler.ts) to the app's bundler, which renames the product in the JavaScript and fails the build if the T3 mark, the Clerk key or the relay URL would ship.

Releases don't build it. To build it by hand, run `node fork/rebrand.ts source` in a throwaway worktree, then [`build-android-nitro.sh`](build-android-nitro.sh) or, on an Apple Silicon Mac with Xcode 26 or later, [`build-ios-nitro.sh`](build-ios-nitro.sh).

Fork features don't need to land in `apps/mobile-nitro`.

## One-time setup

Repository secrets:

| Secret                                                | For                                                                                                                                                                                                                                                       |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN`                             | `claude setup-token`; the weekly update runs on your Claude plan.                                                                                                                                                                                         |
| `FORK_PUSH_TOKEN`                                     | Fine-grained PAT for this repository with Contents and Workflows read/write. Upstream merges carry workflow changes, which `GITHUB_TOKEN` may not push. Its owner must be a repository admin: the "Protect main" ruleset lets only admins push to `main`. |
| `J4_MACOS_CERT_P12`, `J4_MACOS_CERT_PASSWORD`         | `fork/create-macos-signing-cert.sh <output-dir> <owner/repo>` creates one and sets both.                                                                                                                                                                  |
| `J4_ANDROID_KEYSTORE`, `J4_ANDROID_KEYSTORE_PASSWORD` | Base64 PKCS12 keystore with key alias `j4code`, and its password (`keytool -genkeypair -storetype PKCS12 -alias j4code -keyalg RSA -keysize 4096 -validity 36500`).                                                                                       |
| `PUSHOVER_APP_TOKEN`, `PUSHOVER_USER_KEY`             | Optional failure notifications.                                                                                                                                                                                                                           |

macOS and Android only install an update signed by the same certificate or key as the installed app. Back up the `.p12`, the Android keystore and their passwords. If they are lost, users must reinstall by hand once from the next release (Android: uninstall first).

## When upstream changes break the rebrand

`rebrand.ts` fails the release, instead of shipping T3 branding, if something it replaces disappears or moves (the T3 mark in `T3Wordmark.tsx` or the DMG backgrounds, `DESKTOP_APP_ID`, `productName`), or if a T3 mark is left in the built app. When a Nitro pattern goes missing (its bundle ids, scheme, marks or T3 Connect entry points), the release only logs a warning, since it doesn't build Nitro. Update the matching pattern in `rebrand.ts`. To change the icons, edit the SVGs in `branding/` and run `branding/generate.sh`.
