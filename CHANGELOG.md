# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.21.0] - 2026-12-26

### Changed
- PC Link connects to the last PC when AudioLink opens, without opening PC Link first. This also works when Windows starts AudioLink minimized. It is now on for everyone, and **Connect automatically when AudioLink starts** in PC Link turns it off
- With that setting on, a PC stays ready for the last PC while AudioLink runs, also after a disconnect or when the other PC was off for a long time. Before, it had to open PC Link again

## [0.20.1] - 2026-12-26

### Fixed
- PC Link's latency stays below 200 ms, and mostly near its normal value, after the sending PC stalls for a moment, for example when a Teams call starts. AudioLink skips the late sound instead of playing it all with a delay

## [0.20.0] - 2026-12-26

### Added
- PC Link can send a whole audio device: everything that an output device plays, or an input device such as a microphone or line-in. The devices are in the list with the apps, and either PC can choose one. If the device is unplugged, PC Link waits for it

## [0.19.0] - 2026-12-26

### Added
- **Start with Windows** in Settings opens AudioLink when you sign in to Windows
- **Start minimized** in Settings keeps the window in the tray, or in the taskbar with Close to tray off, when Windows starts AudioLink

### Changed
- Opening AudioLink while it already runs, for example in the tray, shows the running window instead of starting a second copy

## [0.18.0] - 2026-12-26

### Added
- **Audio routing** on the home screen: send apps and microphones to one or more outputs on the same PC with cables, each with its own volume and mute. It needs no driver
- Routing continues when AudioLink starts again. Cables of a speaker, headset or microphone that is unplugged stay, and work again when it is plugged in, also in another USB port
- Apps get their own output and volume back when routing stops, when they are removed, and after a crash

## [0.17.1] - 2026-12-26

### Added
- Settings shows the installed version and has a **Check for updates** button, which also works with automatic updates off

### Fixed
- PC Link sends Teams calls with **All audio**. Windows leaves call audio out of app capture, so AudioLink now notices a call and records the speakers while it runs
- PC Link says why when a call cannot be sent: muted speakers, a microphone that plays on the same device, or a single app chosen instead of All audio

### Changed
- PC Link's microphone texts cover call apps as well as games, and long notices are shown in full

## [0.17.0] - 2026-12-26

### Added
- PC Link shows the live latency, ping and packet loss, with a chart of the last 60 seconds

### Changed
- In PC Link, a device selector on the Gaming PC sets where the microphone plays. It replaces the "Set up virtual microphone" button, and works with any output device or virtual cable
- The other PC can change that device too, when both PCs have this version

## [0.16.0] - 2026-12-25

### Added
- Home lists the PCs on the network that share audio, with a Listen button that connects in one click
- Home says what is running and can stop it, and shows the name and address of this PC

### Changed
- Home has a new layout: listen to a PC, share this PC's audio, and PC Link
- AudioLink searches the network while Home is open, not only in Client
- A PC that stops sharing disappears from the list

### Fixed
- Searching for other PCs no longer interferes with the announcements of Server and Broadcast
- AudioLink keeps running when another program uses the discovery port

## [0.15.0] - 2026-12-25

### Added
- Button to copy the address of this PC in Server and Broadcast
- Try again button when a connection fails, with the reason: no answer, incorrect PIN, banned or no free places

### Changed
- Home, Server, Broadcast, Client and Settings are redesigned for the 560 x 700 window and follow the layout of PC Link
- Home shows which way the audio goes in each mode, and what is running
- Client shows the servers on the network and the manual address on one screen
- The latency chart is always visible while audio is received
- Settings fits the default window without scrolling

### Fixed
- Device names of listeners and banned devices are always shown as plain text
- Cancelling a connection no longer shows a disconnected message

## [0.14.2] - 2026-12-25

### Changed
- PC Link uses the same colours and font as the rest of AudioLink, in the dark and the light theme
- The window opens at 560 x 700, which fits every mode, and no longer changes size when PC Link opens

## [0.14.1] - 2026-12-25

### Changed
- PC Link opens inside the AudioLink window instead of a separate one, and the audio keeps running when you go back
- With automatic connection turned on, PC Link connects in the background when AudioLink starts

## [0.14.0] - 2026-12-25

### Added
- PC Link: send game audio from a gaming PC to a streaming PC and bring the microphone back for in-game chat
- Capture all audio, the foreground app or one app
- One-click pairing, encrypted control messages, automatic reconnecting, and control of both PCs from either one
- Adjustable latency (10 to 150 ms), network adapter choice, and live latency, ping and packet loss
- In-game chat through VB-CABLE, with setup steps in the app
- Setup offers to update when AudioLink is already installed

### Changed
- AudioLink asks before it downloads an update, then installs it and reopens by itself
- Updates are checked every 6 hours while AudioLink runs

### Fixed
- Server names found on the network are always shown as plain text

## [0.13.0] - 2026-10-20

### Added
- Cancel button and Esc key for the PIN prompt; Esc also closes the latency chart
- Visible keyboard focus, screen reader labels for icon buttons, and reduced-motion support

### Changed
- Refreshed interface: indigo surfaces and brand gradient taken from the app icon, green primary actions, LED-style level meters and consistent controls across dark and light themes
- Server and Broadcast screens now fit the default window, with the start/stop button pinned to the bottom
- Light theme text, badges and buttons now meet WCAG AA contrast
- Latency history chart keeps "now" at the right edge and follows the active theme

## [0.12.2] - 2026-04-16

### Changed
- Release notes now automatically populated from CHANGELOG.md

## [0.12.1] - 2026-04-15

### Fixed
- Auto-update release type corrected to publish immediately instead of draft

## [0.12.0] - 2026-04-15

### Added
- Auto-update enable/disable toggle in Settings
- GitHub Releases-based auto-update (replaces local update server)

### Changed
- Publish config migrated from generic HTTP server to GitHub Releases provider

## [0.11.3] - 2026-04-15

### Added
- Auto-update support via GitHub Releases using electron-updater
- Global hotkey registration for mute/unmute
- WebRTC audio streaming architecture with IPC-based signaling
- UDP-based auto-discovery of servers on the local network
- Dynamic bitrate selection from 64 kbps to 512 kbps
- Volume boost up to 300% via GainNode
- Real-time RTT and jitter buffer latency monitoring
- NSIS-based Windows installer with per-user install support
- Compact translucent UI with Server, Client, and Broadcast modes

[Unreleased]: https://github.com/NelushaUdaraka/audiolink/compare/v0.17.0...HEAD
[0.17.0]: https://github.com/NelushaUdaraka/audiolink/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/NelushaUdaraka/audiolink/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/NelushaUdaraka/audiolink/compare/v0.14.2...v0.15.0
[0.14.2]: https://github.com/NelushaUdaraka/audiolink/compare/v0.14.1...v0.14.2
[0.14.1]: https://github.com/NelushaUdaraka/audiolink/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/NelushaUdaraka/audiolink/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/NelushaUdaraka/audiolink/compare/v0.12.2...v0.13.0
[0.12.2]: https://github.com/NelushaUdaraka/audiolink/compare/v0.12.1...v0.12.2
[0.12.1]: https://github.com/NelushaUdaraka/audiolink/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/NelushaUdaraka/audiolink/compare/v0.11.3...v0.12.0
[0.11.3]: https://github.com/NelushaUdaraka/audiolink/releases/tag/v0.11.3
