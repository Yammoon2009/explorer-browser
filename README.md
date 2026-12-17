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
