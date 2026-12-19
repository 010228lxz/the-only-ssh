# LinuxSSH

LinuxSSH is a desktop SSH client for **Windows and macOS**. It puts a terminal above an SFTP file browser so you can run a command, inspect its output files, and download them in the same tab. A sidebar shows resource usage on Linux servers without installing an agent.

![LinuxSSH in light mode with a terminal, the /srv/atlas file browser, and server metrics](docs/assets/main-light.png)

[Dark mode](docs/assets/main-dark.png) · [Settings](docs/assets/settings.png) · [Build from source](#build-from-source)

The screenshots use the English frontend with simulated server data. The source tree still reports version 0.4.6. The [upstream releases](https://github.com/majorOUC/LinuxSSH/releases) are separate builds and may have a different interface and update behavior.

## Install

Build this checkout to get the English interface shown above. If you already have a package from a trusted build, choose the one for your computer.

| System | Package | How to run it |
| --- | --- | --- |
| Windows 10 or 11, x64 | `*-setup.exe` | Run the installer. The desktop UI uses WebView2. |
| Windows, portable | `linuxssh.exe` | Put the executable in a folder you control and open it. |
| macOS 11 or later, Apple silicon | `*_aarch64.dmg` | Open the disk image and drag LinuxSSH into Applications. |
| macOS 11 or later, Intel | `*_x64.dmg` | Open the disk image and drag LinuxSSH into Applications. |

On a Mac, check **Apple menu → About This Mac** to identify your processor. If your operating system flags an unsigned package, verify its origin before running it.

## Connect to a server

1. Choose **New connection**. Enter the hostname, port, and username, or select an entry imported from `~/.ssh/config`.
2. Choose **Password** or **Private key**. For an encrypted key, enter its passphrase. LinuxSSH supports Ed25519, ECDSA, and RSA keys.
3. Select **Save and connect**. Compare the host key fingerprint with one obtained independently from your administrator or server console. Select **Trust and connect** only after they match.
4. Use **+** to open another terminal. If the connection drops, choose **Reconnect** to reuse the tab.

If a saved host key changes, LinuxSSH pauses the connection and shows both fingerprints. Verify the new key before replacing the saved one. The SSH config importer understands aliases and `Include` directives. Entries marked **Jump** need a direct route because this client does not implement `ProxyJump`.

## Work in a session

- **Terminal** — Use ⌘C and ⌘V on macOS or Ctrl+Shift+C and Ctrl+Shift+V on Windows. Ctrl+C copies selected text. With no selection it sends an interrupt to the remote process.
- **Files** — Navigate with the tree or breadcrumbs. Double-click a file to download it. Use **Upload**, **Upload folder**, or drop files onto the file panel. The destination is the folder shown in the breadcrumb bar.
- **Conflicts** — Choose whether to overwrite or skip matching files. If another process creates a destination during a transfer, LinuxSSH asks before retrying. A folder retry starts the whole transfer again. **Keep existing** preserves files already copied.
- **Transfers** — Open **Transfers** to check progress, cancel a task, or clear completed entries. Recursive transfers skip symbolic links within the tree. Downloads also skip special files such as pipes and device nodes.
- **Monitor** — LinuxSSH samples Linux metrics about every two seconds. A background scan measures top-level directories roughly every 30 seconds and sorts them by size. **Used** is the directory’s size on its filesystem. **Free** is space available on that filesystem, so several directories may show the same free space.

Drag the dividers to resize the sidebar, file tree, and terminal. **Settings** lets you switch themes, rename connections, remove saved hosts, and check for releases.

## Local data

| Data | Location |
| --- | --- |
| Saved connections | `hosts.json` in `%APPDATA%\LinuxSSH` on Windows or `~/Library/Application Support/LinuxSSH` on macOS |
| Trusted server fingerprints | `known_hosts.json` beside `hosts.json` |
| Remembered passwords | Windows Credential Manager or macOS Keychain under the service name `LinuxSSH` |
| Appearance, layout, and update folders | Local storage in the app’s WebView |
| SSH config backups | The ten most recent `config.bak-*` files beside `~/.ssh/config` |

LinuxSSH saves a remembered password after successful authentication. Removing a saved connection also removes its stored credential and closes its sessions. If the connection list cannot be parsed, the app reports the error and backs up the damaged file before a later save.

## Build from source

Use Node.js 22 or later, npm, and stable Rust. The React and TypeScript frontend runs in Tauri 2. The Rust backend uses `ssh2` with vendored OpenSSL.

- On Windows, install the MSVC Rust toolchain, Visual Studio Build Tools with the C++ desktop workload, WebView2, and Perl. NASM is optional.
- On macOS, install the Xcode command line tools.

Run these commands from the project root.

```sh
npm ci
npm run tauri dev
```

For a distributable package, run the command for the current platform.

| Platform | Command | Output under `src-tauri/target/release/` |
| --- | --- | --- |
| Windows | `npm run tauri build -- --bundles nsis` | `bundle/nsis/` and `linuxssh.exe` |
| macOS | `npm run tauri build -- --bundles app,dmg` | `bundle/macos/` and `bundle/dmg/` |

## Verify changes

Build the frontend first so Tauri can embed `dist/`. The browser tests exercise the production frontend with mock Tauri commands and events.

```sh
npm run build
npx playwright install chromium webkit --only-shell
npm run test:ui
npm run screenshots
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

The screenshot command replaces the three previews in `docs/assets/`. On Unix, the SSH integration tests start a temporary loopback server when `sshd` and `ssh-keygen` are available. To run the two additional Linux tests, use a disposable account with a writable home directory. The tests upload, replace, and remove a test file and run the monitor.

```sh
LINUXSSH_TEST_REMOTE=127.0.0.1:2222:demo:/path/to/test_key \
  cargo test --manifest-path src-tauri/Cargo.toml remote_ -- --ignored --nocapture
```

[CI](.github/workflows/ci.yml) runs on pull requests and pushes to `main`. The [Windows](.github/workflows/windows.yml) and [macOS](.github/workflows/macos.yml) packaging workflows run on version tags or manual dispatch. Their native update tests use disposable signing keys and locally built packages.

## Release verification

**Settings → Check for updates** queries GitHub Releases for `majorOUC/LinuxSSH`. A build without a trusted public key can show release information, but in-app downloads are disabled. A configured build requires a newer version, a valid Ed25519 signature for the release tag, filename, and SHA-256 digest, and a matching package hash. It checks the bytes again when staging the installer. Windows starts the silent installer. macOS opens the verified disk image for manual installation.

Maintainers can follow the [update signing guide](docs/signing.md) to configure a build and sign release assets. Update signatures are separate from Windows code signing and macOS notarization.

## License

[MIT](LICENSE) · Copyright © 2026 wangmengzhe (majorOUC)
