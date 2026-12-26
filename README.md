# AudioLink 🎧

[![GitHub release](https://img.shields.io/github/v/release/NelushaUdaraka/audiolink)](https://github.com/NelushaUdaraka/audiolink/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/NelushaUdaraka/audiolink/release.yml)](https://github.com/NelushaUdaraka/audiolink/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

AudioLink is a high-performance, low-latency audio streaming utility for your local network. Built with Electron, it lets you stream system audio or microphone input from one Windows device to one or many others with minimal delay.

## ⬇️ Download

Grab the latest Windows installer from the [Releases](https://github.com/NelushaUdaraka/audiolink/releases/latest) page.

## ✨ Key Features

- **🚀 Ultra-Low Latency**: Powered by WebRTC DataChannels and the Web Audio API for near-instantaneous streaming.
- **🔁 PC Link**: Two-way audio between a gaming PC and a streaming PC, with single-app capture.
- **🔀 Audio Routing**: Send any app or microphone to several outputs on the same PC, without a driver.
- **📡 Three Streaming Modes**: Server (1-to-1), Broadcast (1-to-many), and Client modes.
- **🔊 Volume Boost**: Integrated `GainNode` allows audio amplification up to **300%** to fix quiet sources.
- **📉 Dynamic Bitrate**: Selectable audio quality from **64 kbps** (efficiency) up to **512 kbps** (high quality).
- **🔍 Auto-Discovery**: Automatically finds active servers on the local network via UDP — no IP addresses to memorize.
- **🔒 PIN Protection**: Optional PIN lock on Server and Broadcast modes to restrict who can connect.
- **🚫 Client Blacklisting**: Ban specific devices from reconnecting by MAC address.
- **⏱️ Latency Monitoring**: Real-time RTT and Jitter Buffer stats for smooth playback diagnostics.
- **⌨️ Global Hotkeys**: System-wide shortcuts for mute, volume up/down, and disconnect.
- **🔄 Auto-Update**: Asks to install new releases from GitHub.
- **💾 Smart Persistence**: Remembers your last connected IP, port, audio device, and settings across reboots.
- **🎨 Appearance Controls**: Adjustable window opacity and dark/light theme toggle.
- **📱 Compact UI**: Modern, translucent interface designed to sit neatly on your desktop.
- **🛠️ Professional Installer**: Easy deployment via an NSIS-based Windows Setup wizard with per-user install support.

## 📝 Usage

### Server Mode (1-to-1)
1. Click **Server** on the main menu.
2. Select your **Audio Source** (system audio or microphone).
3. Choose your desired **Audio Quality** and optionally set a **PIN**.
4. Click **Start Streaming**.
5. Clients on the same network will discover you automatically, or connect manually using the displayed IP.

### Broadcast Mode (1-to-many)
1. Click **Broadcast** on the main menu.
2. Select your **Audio Source** and set the maximum number of simultaneous clients (1–10).
3. Optionally set a **PIN** to restrict access.
4. Click **Start Broadcasting**.
5. All clients that connect will receive the same audio stream simultaneously.

### Client Mode
1. The main menu lists the PCs on your network that share audio, found via UDP discovery.
2. Click **Listen** next to a PC, and enter its **PIN** if it asks for one.
3. If discovery is blocked by a firewall, click **Enter an address instead**, enter the server's address and click **Connect**.
4. Adjust the **Volume** slider as needed (supports up to 300% boost).

### PC Link (gaming PC + streaming PC)

PC Link sends game audio from a Gaming PC to a Streaming PC and brings the microphone back for game chat and calls. Both PCs need Windows 11 and the same network, and a wired connection works best.

1. Click **PC Link** on both PCs.
2. On one PC, click **Connect** next to the other PC. The first time, click **Allow** on the other one.
3. Use the arrows between the PC names if the Gaming PC and Streaming PC are the wrong way around.
4. Choose what to send: all audio, the foreground app, one app, everything that an output device plays, or an input device such as a microphone or line-in. Then choose where it plays.
5. For game chat and calls, install [VB-CABLE](https://vb-audio.com/Cable/) on the Gaming PC and choose **CABLE Input** as the mic output device in PC Link. Then pick **CABLE Output** as the microphone in the game or call app. Other virtual cables work too. VB-CABLE is donationware by VB-Audio, all participations are welcome.

To take Teams calls from a laptop on your PC, make the laptop the Gaming PC and choose **All audio**. In Teams on the laptop, keep your normal speaker and pick **CABLE Output** as the microphone. Turn the laptop's volume down if you like, but do not mute it, because Windows then leaves nothing of the call to send.

After that, AudioLink connects to the same PC again whenever it opens, also when Windows starts it and without opening PC Link. To turn that off, clear **Connect automatically when AudioLink starts** in PC Link while the PCs are not connected.

Either PC can change every setting. The audio keeps running when you go back to the home screen or close AudioLink to the tray. If you hear gaps, raise **Audio latency** in the PC Link settings. Some games with kernel-level anti-cheat block audio capture.

### Audio routing (one PC)

Audio routing sends apps and microphones to any speakers, headphones or virtual cables on this PC. It needs Windows 11 and no driver.

1. Click **Audio routing** on the main menu.
2. Click **Add input** and choose an app or a microphone. An app starts with a cable to the output where it plays now.
3. Click **Add output** and choose where sound can go.
4. Drag from the **+** of an input to an output, or click the **+** and choose one. An input can have a cable to several outputs.
5. Set the volume of each cable on the input, and the volume of the whole device on the output.
6. To remove a cable, click it and then its **×**, or press Delete.

Routing keeps running when you leave the screen or close AudioLink to the tray, and continues the next time AudioLink starts. If you unplug a device, its cables stay and work again when you plug it back in. **Stop routing** gives every app its own output and volume back. An app plays its first cable directly, and the other cables are copies with a small delay. Apps that choose their own output, and some protected apps, cannot be moved or copied, and their card says so.

### Settings
- **Theme**: Switch between dark and light mode.
- **Opacity**: Adjust window transparency (20%–100%).
- **Start with Windows**: Open AudioLink when you sign in to Windows.
- **Start minimized**: When Windows starts AudioLink, keep it in the tray, or in the taskbar if Close to tray is off.
- **Close to tray**: Keep AudioLink running in the system tray when the window is closed.
- **Global Hotkeys**: Bind system-wide shortcuts for mute, volume up/down, and disconnect.
- **Auto-Update**: Toggle automatic update checks (enabled by default), or click **Check for updates** to look for a new release now.
- **Export / Import**: Back up and restore all settings as a JSON file.

## 🚀 Development

### Prerequisites

- [Node.js](https://nodejs.org/) v18 or higher
- [npm](https://www.npmjs.com/)

### Setup

```bash
git clone https://github.com/NelushaUdaraka/audiolink.git
cd audiolink
npm install
npm run dev
```

### Build

```bash
# Compile only
npm run build

# Create Windows installer (dist/AudioLink-Setup-x.x.x.exe)
npm run make
```

### PC Link capture helper

PC Link captures app audio with a small Windows program in `native/capture-helper`. Building it needs CMake and the Visual Studio C++ build tools. `npm run make` builds it too:

```bash
npm run build:helper
```

### Tests

```bash
npm run typecheck
npm test
```

Every pull request also builds an installer: download `AudioLink-Setup` from the **Windows build** workflow run.

### Release

Push a version tag to trigger the GitHub Actions release workflow:

```bash
git tag -a v1.0.0 -m "Release v1.0.0"
git push origin v1.0.0
```

## 🛠️ Technology Stack

| Layer | Technology |
|---|---|
| Runtime | [Electron](https://www.electronjs.org/) |
| Build | [electron-vite](https://evite.netlify.app/) + [Vite](https://vitejs.dev/) |
| Language | [TypeScript](https://www.typescriptlang.org/) |
| Streaming | [WebRTC](https://webrtc.org/) + [Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API) |
| Signaling | WebSocket (`ws`) |
| Discovery | Node.js `dgram` (UDP) |
| Auto-Update | [electron-updater](https://www.electron.build/auto-update) |
| Installer | [electron-builder](https://www.electron.build/) NSIS |

## 🛡️ License

MIT — see [LICENSE](LICENSE) for details.
