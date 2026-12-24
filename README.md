# The Only SSH

**The Only SSH** is an improved fork of [LinuxSSH](https://github.com/majorOUC/LinuxSSH), originally created by [wangmengzhe (majorOUC)](https://github.com/majorOUC) and released under the [MIT License](LICENSE).

This independently maintained desktop client for **macOS and Windows** combines local shells, SSH terminals, port forwarding and a remote file editor. Save split layouts as workspaces, reuse command snippets and manage services from the same window.

## Overview

[Drag tabs into split panes](#organize-your-terminals) to watch a log alongside a shell, then save the layout as a workspace. [Customize themes, font size and shortcuts](#customize-appearance-and-shortcuts) to suit your setup.

Keep the terminal full height, dock the SFTP browser below it, or open files in a dedicated tab. You can edit source files and transfer folders without leaving your SSH session. The Monitor sidebar shows Linux server resource usage without installing an agent.

![The Only SSH in light mode with a terminal, the /srv/atlas file browser, and server metrics](docs/assets/main-light.png)

[Terminal only](docs/assets/terminal.png) · [Split panes and command palette](docs/assets/commands.png) · [Docked editor](docs/assets/main-dark.png) · [SFTP tab](docs/assets/sftp.png) · [Connection diagnostics](docs/assets/connection.png) · [Server tools](docs/assets/server-tools.png) · [Build from source](#build-from-source)

The screenshots use the production frontend with simulated server data and macOS window controls.

## Install

[Build from source](#build-from-source) or use a trusted build of The Only SSH from [this repository’s releases](https://github.com/010228lxz/the-only-ssh/releases) when available.

| System | Package | How to run it |
| --- | --- | --- |
| Windows 10 or 11, x64 | `*-setup.exe` | Run the installer. The desktop UI uses WebView2. |
| Windows, portable | `the-only-ssh.exe` | Put the executable in a folder you control and open it. |
| macOS 11 or later, Apple silicon | `*_aarch64.dmg` | Open the disk image and drag The Only SSH into Applications. |
| macOS 11 or later, Intel | `*_x64.dmg` | Open the disk image and drag The Only SSH into Applications. |

On a Mac, check **Apple menu → About This Mac** to identify your processor. If your operating system flags an unsigned package, verify its origin before running it.

## Connect to a server

1. Choose **New Connection**. Enter the hostname, port, and username, or select an entry imported from `~/.ssh/config`.
2. Choose **Password** or **Private Key**. For an encrypted key, enter its passphrase. The Only SSH supports Ed25519, ECDSA, and RSA keys.
3. Select **Save and Connect**. Compare the host key fingerprint with one obtained independently from your administrator or server console. Select **Trust and connect** only after they match.
4. Use **+** to open another terminal. If the connection drops, choose **Reconnect** to reuse the tab.

If a saved host key changes, The Only SSH pauses the connection and shows both fingerprints. Verify the new key before replacing the saved one. The SSH config importer understands aliases and `Include` directives. For `ProxyJump`, use a saved alias for each hop, in order. **Import All** resolves matching aliases first and skips unresolved routes. For a literal address, a user override or a nonstandard port, save a separate gateway profile and select it under **Connection options**. The importer does not run `ProxyCommand`.

### Connection options

- **Jump hosts** — Add up to four saved hosts in connection order. Each hop uses its own credentials and host-key check. A missing or failed hop stops the connection. Remove a hop by clicking its name in the route.
- **Reconnect after network loss** — Opt in per host. Retries start after 2, 4, 8, 16 and 32 seconds, pausing while offline or while editing a file. A credential or trust prompt requires a manual reconnect. **Stop retry** cancels recovery. Ending a shell normally leaves it closed.
- **Attach to tmux on login** — Enter a simple session name such as `work` to create or reattach to that session. The server must have `tmux` installed. Leave the field empty for the normal login shell. Reconnecting starts a fresh SSH transport. File transfers and tunnels must be restarted separately.

If the server is unreachable, check the step and error in the connection sheet. A TCP failure happens before authentication. On macOS, error 65 can indicate a routing problem or blocked local-network access. Check the network and VPN, then review **System Settings → Privacy & Security → Local Network** and reopen The Only SSH.

## Organize your terminals

The tables in this guide show the default shortcuts. You can change them in **Settings → Shortcuts**.

| Action | macOS | Windows |
| --- | --- | --- |
| Search hosts, commands, settings and the current remote folder | ⌘K | Ctrl+Shift+K |
| Search the focused terminal and its scrollback | ⌘F | Ctrl+Shift+F |
| Open another terminal to the right | ⌘D | Ctrl+Shift+D |
| Open another terminal below | ⇧⌘D | Ctrl+Alt+Shift+D |

In the command palette, use ↑ and ↓ to select a result, Enter to open it and Escape to dismiss the palette. A folder result navigates there. A file result selects the file for review. Terminal search supports whole words, match case and case-sensitive regular expressions. Enter and Shift+Enter move between matches.

Choose **Local Terminal** on the welcome screen or in the **+** menu to open your Mac’s default shell or Windows PowerShell. The command palette also offers **Split Right · Local Terminal**. Local panes support search, snippets and workspaces. SFTP and monitoring are available in remote panes.

New connections open with a full-height terminal unless the current session has SFTP docked. Select **SFTP** or **Monitor** in the title bar to show these tools for the focused session. Choose **Split terminal** to open a new shell alongside the current one.

To rearrange running sessions without losing scrollback, drag a terminal tab or a pane header.

- Drop on a highlighted left, right, top or bottom edge to split the destination. Dragging a whole tab keeps its panes together.
- To reach another tab, hover over it briefly, then move to the desired pane. Drop a pane header in the center to swap the two panes.
- Drag a pane header to the tab bar to give it its own tab in the same window. Drag tabs along the bar to reorder them.
- Press Escape to cancel a drag. Drag a divider to resize the panes, or double-click it to center the divider.

Select **Hosts**, **Snippets** or **Workspaces** in the sidebar. Use **+ → Edit SSH Config** to open your local SSH configuration.

- Choose **New Snippet** to save a single-line command such as `journalctl -u {{service}} -n {{lines}}`. You can group commands into folders. Values are substituted literally, so check quoting in the preview. **Insert into Terminal** pastes the command without sending Enter. Keep secrets out of snippets.
- Choose **Save Workspace** to capture the current tabs, pane arrangement, focused terminal, SFTP folders, view modes, split heights and Follow Shell settings. Reopen the layout from the welcome screen, sidebar or command palette. Existing sessions stay open. Each saved pane connects afresh and may prompt for authentication or host verification. Running processes and terminal history are outside the saved layout.
- If a shell reports its working directory via OSC 7, the workspace remembers that path separately. **Insert cd** pastes a quoted command for review. Press Enter to change into that folder.

## Customize appearance and shortcuts

Open **Settings → Appearance** to choose Follow system, Light, Dark, Pure black (`#000000`) or Frosted matte glass. The glass effect depends on the window material available on your desktop. The app uses opaque surfaces when the system requests reduced transparency or higher contrast.

Turn off **Sync terminal theme with app** to choose a separate theme for the terminal background, text, cursor and ANSI colors. For example, pair [Frosted matte glass with a Pure black terminal](docs/assets/settings.png). Linking the two again preserves the independent terminal choice for later.

The font controls apply immediately to all terminals. Choose 9–40 px, or reset to 16 px. On macOS these commands also appear in **View**.

| Action | macOS | Windows |
| --- | --- | --- |
| Increase Font Size | ⌘+ or ⌘= | Ctrl++ or Ctrl+= |
| Decrease Font Size | ⌘− | Ctrl+- |
| Restore Default Font Size | ⌘0 | Ctrl+0 |

In [**Settings → Shortcuts**](docs/assets/keybindings.png), search by action or key combination. Select a binding and press the new keys, Backspace to clear it, or Escape to cancel. If another action uses those keys in the same context, the warning identifies it. Use the reset arrow beside one action or **Reset all** for every shortcut.

## Work in a session

- **Terminal** — Use ⌘C and ⌘V on macOS or Ctrl+Shift+C and Ctrl+Shift+V on Windows. Ctrl+C copies selected text. With no selection it sends an interrupt to the remote process.
- **Files** — Navigate with the tree, breadcrumbs or Back and Forward buttons. Double-click a file to download it. Use **Upload**, **Upload → Upload Folder**, or drop files onto the file panel. The destination is the folder shown in the breadcrumb bar.
- **Conflicts** — Choose whether to overwrite or skip matching files. If another process creates a destination during a transfer, The Only SSH asks before retrying. A folder retry starts the whole transfer again. **Keep existing** preserves files already copied.
- **Transfers** — Open **Transfers** to check progress, cancel a task, or clear completed entries. Recursive transfers skip symbolic links within the tree. Downloads also skip special files such as pipes and device nodes.
- **Monitor** — The Only SSH samples Linux metrics about every two seconds. A background scan measures top-level directories roughly every 30 seconds and sorts them by size. **Used** is the directory’s size on its filesystem. **Free** is space available on that filesystem, so several directories may show the same free space.

Drag the dividers to resize the sidebar, file tree, and terminal. **Settings** lets you switch themes, rename connections, remove saved hosts, and check for releases.

## Server tools

On a connected remote terminal, open **Server Tools** from the sidebar. The header identifies the session that will receive each action. The command palette also opens each tool directly.

| Tool | How it works |
| --- | --- |
| Local tunnel | Forward a port on `127.0.0.1` to a destination reached from the server. For example, use local port `8080` to reach `127.0.0.1:80` on the server. |
| Remote tunnel | Request a server loopback port that forwards to a port on this computer’s `127.0.0.1`. Check the server’s `GatewayPorts` policy, which can override the requested bind address. |
| Dynamic tunnel | Point a local SOCKS5 client at `127.0.0.1` and the chosen port. Supports TCP CONNECT. Other users on the same machine can use this listener. |
| Docker | Filter containers by name, ID, image or status. Read the latest 150 log lines or confirm a start, stop or restart. |
| Services | Filter loaded systemd service units. Read their latest 150 journal lines and confirm changes. |
| Alerts | Set CPU, memory or disk thresholds by host. Clear a field to disable it. In-app alerts fire on crossing the threshold, at most once per minute per metric. Recent alerts stay in memory while the app is open. |

Tunnels belong to the current SSH session. **Stop** closes a tunnel and its clients. Forwarding requires permission on the SSH server. Docker and systemd actions run with the SSH user’s permissions and never request elevated access. The relevant command-line tools must be available on the server.

Click the CPU graph in **Monitor** to inspect processes. Select a directory in **Directory Usage** to browse it in SFTP.

## Optional folder sync

Sync is off by default. In **Settings → Folder Sync**, choose a folder in iCloud Drive or another shared location. **Publish to Folder** writes `the-only-ssh.sync.json`. On another device, select the same folder, review the preview and choose **Apply to This Computer**. Use **Refresh** to read subsequent changes. Publishing again replaces the shared snapshot after confirmation.

The file contains the app theme, sidebar width, editor preference and a list of direct hosts with names, groups, addresses, ports and usernames in plain text. Choose a trusted folder. Terminal theme and linking preferences, font size and shortcuts stay on each device. Passwords, private keys, key paths, trust decisions, routed hosts, snippets and automatic commands stay local. Applying adds missing profiles as password-prompt connections, preserves existing hosts and never connects automatically. Configure private keys locally if needed. **Disconnect** forgets the folder and leaves the shared file in place.

## Browse and edit remote files

Choose **SFTP** in the titlebar to dock the browser, hide it or open a dedicated tab for the focused session. The file toolbar’s **×** hides the browser. The **×** inside the preview closes only the inspector. Closing an SFTP tab keeps its SSH session and transfers running. Reopen the browser to return to the same folder and draft. Save your work before quitting the app.

| Action | macOS | Windows |
| --- | --- | --- |
| Toggle the docked browser | ⌘J | Ctrl+Shift+J |
| Open the SFTP tab | ⇧⌘J | Ctrl+Alt+Shift+J |
| Preview a selected file | Space | Space |
| Rename a selected item | Return | Enter |
| Get Info | ⌘I | Ctrl+I |
| Copy and paste between SFTP folders | ⌘C, ⌘V | Ctrl+C, Ctrl+V |
| Duplicate a selection | ⌘D | Ctrl+D |
| Show or hide dotfiles | ⇧⌘. | Ctrl+Shift+. |
| Save in the built-in editor | ⌘S | Ctrl+S |

The dock and tab shortcuts work across the workspace. Save applies in the editor. The other file shortcuts apply when the file list has focus.

Shift-click selects a range. Command-click on macOS or Ctrl-click on Windows toggles individual items. Drag a selection onto a folder, a breadcrumb or a tree entry to move it. Right-click or use **…** for more actions. You can choose **Edit on Double-Click** to change the default download behavior.

### Quick Look and editing

- **Space** previews UTF-8 source and text including Markdown, JSON, YAML and configuration files. It also displays PNG, JPEG, GIF and WebP images up to 4 MiB. Download other binary documents to view them locally. Drag the preview’s left edge to resize it or use the expand button to fill the file area.
- **Live Tail** displays the last 64 KiB of a log and refreshes every two seconds while visible. Large text files have a read-only preview. Editing is limited to complete UTF-8 files up to 1 MiB.
- **Edit** opens the built-in editor. A dot marks unsaved changes. The Only SSH checks the remote revision and preserves the owner, group and permission bits when replacing a file. If the server copy changed, copy your draft somewhere safe before choosing **Reload**. Replacement uses a temporary sibling and a backup rename, so the directory must be writable. A lost connection during replacement can leave a `.the-only-ssh-*.bak` file.
- The external editor button opens a temporary copy in **VS Code**, **Cursor** or a selected editor. Confirm **Open and Sync** to upload saved changes automatically. Wait for the save confirmation before stopping sync. Stopping removes the temporary copy. Only open files from trusted sources in an external editor.
- **Get Info** shows the file’s attributes. To change permissions, enter an octal mode such as `640`. Owner and group use numeric IDs. The server enforces access rights.

### Folder navigation and transfers

- Enable **Follow Shell** to follow directory changes reported by the focused shell through OSC 7. For other shells, use the breadcrumb menu’s **Go to Folder**. **Insert cd in Terminal** pastes a quoted command for review. Press Enter to run it. Use the same menu to bookmark a directory for this host.
- **Copy to Server** copies to the displayed folder of another connected session through a temporary local directory. Make sure there is enough free disk space. Copies and ZIP operations stop on existing destinations. Multi-item operations can leave already completed items in place.
- **Compress to ZIP** and **Extract ZIP** use local staging and upload the result. Extraction rejects symlinks and unsafe names and allows up to 10,000 entries and 512 MiB of expanded data.
- **Resume Download** appends to an existing partial local file that you select. The Only SSH compares the first and last 64 KiB of the partial file with the corresponding remote bytes. Only resume a trusted partial copy. The middle of the existing data is unchecked. Standard cancelled downloads remove their temporary files.
- **Compare Local Folder** lists differences in names, types, sizes and modification times at the top level. It does not compare file contents or change either folder.

## Local data

| Data | Location |
| --- | --- |
| Saved connections | `hosts.json` in `%APPDATA%\LinuxSSH` on Windows or `~/Library/Application Support/LinuxSSH` on macOS |
| Trusted server fingerprints | `known_hosts.json` beside `hosts.json` |
| Remembered passwords | Windows Credential Manager or macOS Keychain under the service name `LinuxSSH` |
| Themes, font size, shortcuts, recent host IDs, layout, plain-text snippets, bookmarks, alert thresholds, workspace paths, sync and update folders | Local storage in the app’s WebView |
| SSH config backups | The ten most recent `config.bak-*` files beside `~/.ssh/config` |

For compatibility, The Only SSH uses the original LinuxSSH connection files and credential service. Both apps can change the same saved connections. The new bundle identifier gives the app its own identity, so WebView preferences may start fresh.

The Only SSH saves a remembered password or key passphrase after successful authentication. Removing a saved connection also removes its stored credential and closes its sessions. If the connection list cannot be parsed, the app reports the error and backs up the damaged file before a later save.

## Build from source

Use Node.js 22 or later, npm, and stable Rust. The React and TypeScript frontend runs in Tauri 2. The Rust backend uses `ssh2` with vendored OpenSSL.

- On Windows, install the MSVC Rust toolchain, Visual Studio Build Tools with the C++ desktop workload, WebView2, and Perl. NASM is optional.
- On macOS, install the Xcode command line tools.

Run these commands from the project root.

```sh
npm ci
npm run tauri dev
```

To package the app, run the command for the current platform.

| Platform | Command | Output under `src-tauri/target/release/` |
| --- | --- | --- |
| Windows | `npm run tauri build -- --bundles nsis` | `bundle/nsis/` and `the-only-ssh.exe` |
| macOS | `npm run tauri build -- --bundles app,dmg` | `bundle/macos/` and `bundle/dmg/` |

Local macOS builds use an ad hoc signature covering the entire app bundle. The build includes a local-network usage description in `Info.plist`. For public distribution, arrange Developer ID signing and notarization separately.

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

The screenshot command refreshes the README previews in `docs/assets/`. On Unix, the SSH integration tests start a temporary loopback server when `sshd` and `ssh-keygen` are available. To run the two additional Linux tests, use a disposable account with a writable home directory. The tests upload, replace, and remove a test file and run the monitor.

```sh
THE_ONLY_SSH_TEST_REMOTE=127.0.0.1:2222:demo:/path/to/test_key \
  cargo test --manifest-path src-tauri/Cargo.toml remote_ -- --ignored --nocapture
```

[CI](.github/workflows/ci.yml) runs on pull requests and pushes to `main`. The [Windows](.github/workflows/windows.yml) and [macOS](.github/workflows/macos.yml) packaging workflows run on version tags or manual dispatch. Their native update tests use disposable signing keys and locally built packages.

## Release verification

**Settings → Updates → Check for updates** queries GitHub Releases for `010228lxz/the-only-ssh`. The app uses an unauthenticated request, so in-app update checks require a publicly accessible release. For private builds, use the signed packages directly. A build without a trusted public key can show release information, but in-app downloads are disabled. A configured build requires a newer version, a valid Ed25519 signature for the release tag, filename, and SHA-256 digest, and a matching package hash. It checks the bytes again when staging the installer. Windows starts the silent installer. macOS opens the verified disk image for manual installation.

Maintainers can follow the [update signing guide](docs/signing.md) to configure a build and sign release assets. Update signatures are separate from Windows code signing and macOS notarization.

## License

[MIT](LICENSE) · Copyright © 2026 wangmengzhe (majorOUC)
