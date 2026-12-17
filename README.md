# Photos (Explorer)

A modern Chromium-based browser built with Electron, React and TypeScript.

> **Demo project.** This is a personal exploration project, not a commercial product. The app name and icon are
> placeholders used for demonstration only. The icon is not original artwork, and this project is not affiliated with, endorsed
> by or connected to any company or product that uses a similar name or icon.

## Development

```
npm install
npm run dev
```

## Build

```
npm run dist
```

Pushing to `main` runs the GitHub Actions workflow in `.github/workflows/release.yml`. It publishes a GitHub release
when the version in `package.json` has no release yet.

## Password manager

Saves logins (with a "save password?" prompt), suggests them on login forms (including two-step logins), proposes a strong password on
sign-up forms, flags weak and reused passwords (checked locally), and acts as a software passkey provider.
It needs the PIN lock: everything is encrypted with AES-256-GCM using a key derived from the unlocked PIN keyring, one vault per
profile. Viewing, copying or exporting a password and approving a passkey need the PIN (5 idle minutes). Private windows never use it.

- `src/core/passwords/` is the manager itself (encryption, logins, site matching, CSV, WebAuthn authenticator). It never imports Electron:
  it takes a 32-byte key and a storage adapter, so a standalone app can reuse it by supplying a master-password key
  (`deriveKeyFromPassword`) and its own storage.
- `src/main/passwords.ts` is the browser glue: per-profile vaults, the PIN window, prompts, and the few calls a web page may make
  (it judges every call by the sender frame's real URL, never an origin the page sends).
- `src/preload/web.ts` runs in web pages: field detection, the suggestion dropdown, submit detection, and the WebAuthn bridge.
- `npm run test:passwords` runs the core tests.

Not supported yet: syncing between devices, passkey conditional UI (autofill-style sign-in), and non-ES256 passkeys.
