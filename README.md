# Aidot Lights

A small Windows desktop app to control AiDot Wi-Fi lights from the computer:
switch lights on and off, change brightness, change color temperature
(warmth), pick a color on lights that support it, and apply scenes.

## Open the app

- Packaged app: run `release/Aidot-Lights.exe` (single portable file, Windows x64).
- Desktop shortcut: `Aidot Lights` (same exe, with the app icon).
- From source: `bun install`, then `bun run start`.

At first start, sign in with the email and password of your AiDot app account.
The login is entered inside the app, never in a chat. With "Stay signed in on
this computer" checked, the email and an encrypted password are saved in
`%APPDATA%\Aidot Lights\session.json` with Windows DPAPI (`safeStorage`), so the
app opens straight to your lights next time.

## Scenes

- Built-in scenes: Warm White (2700 K, 80%), Cool White (6000 K, 90%),
  Reading (4500 K, 100%), Movie (orange, 20%), Night (2200 K, 10%),
  Party (pink, 100%).
- Click a scene tile to apply it to all lights at once. Use the Scene menu on
  a light card to apply a scene to one light.
- "+ New scene" saves a custom scene with your own name, color or warmth, and
  brightness. Custom scenes are stored in `%APPDATA%\Aidot Lights\settings.json`
  and can be removed with the × on the tile.
- Applying a scene sends one command per light with power on, brightness and
  color together, so lights that are off come on with the scene.
- The active scene shows on the tile and on each light card. It stays until
  you change brightness, warmth, color or mode by hand, or apply another scene.
  An on/off toggle keeps the scene. A scene is a fixed look; nothing cycles or
  changes colors on its own.
- The last color mode (White or Color) of each light is remembered.

## Start with Windows

The "Start with Windows" switch in the top bar adds or removes a Windows
startup entry (current user, `HKCU\...\CurrentVersion\Run`) that points to the
real `Aidot-Lights.exe`. Turn the switch off to stop the app from opening at
sign-in.

## Launch icon

`build/icon.ico` (built from `build/icon-source.jpg` by `bun run icon`) is used
for the exe, the window, and the desktop shortcut. `build/icon.png` is the
same image at 512 px.

## How it works

- Electron app: main process in `electron/`, UI in `src/renderer/`.
- Cloud login and device list: the same endpoints as the official
  `python-AiDot` library (`prod-<region>-api.arnoo.com/v35`). The password is
  RSA encrypted before it is sent.
- Light control goes directly over the local network (TCP port 10000, AES-128
  ECB, the per-light key from the cloud). UDP discovery on port 6666 finds a
  light whose IP address changed.
- No separate helper service: the Electron main process is the backend.

## Commands

```sh
bun run start      # build and open the app from source
bun run build      # build UI and main process into dist/
bun run package    # build release/Aidot-Lights.exe (Windows x64, portable)
bun run icon       # rebuild build/icon.ico and build/icon.png
bun test           # protocol and scene tests against a fake light
bun run typecheck  # TypeScript check
```

## Files

- `electron/aidot/cloud.ts` — AiDot cloud login, token refresh, device list.
- `electron/aidot/device.ts` — local TCP connection to one light, status,
  controls and scene commands.
- `electron/aidot/discover.ts` — local network discovery.
- `electron/aidot/crypto.ts` — RSA password encryption, AES helpers.
- `electron/manager.ts` — session, saved login, light list, scenes, settings.
- `electron/main.ts` — window, icon, start-with-Windows entry, IPC.
- `src/scenes.ts` — built-in scenes and custom scene checks.
- `src/renderer/main.ts`, `src/renderer/style.css` — the UI.

## Limitations

- Lights must already be added to your account in the AiDot app.
- Only Wi-Fi lights that use the AiDot cloud account are listed.
- Scenes are fixed color and brightness looks, not animated effects.
- The exe is not code-signed, so Windows may show a SmartScreen warning on
  another computer.
