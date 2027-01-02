<p align="center">
  <img src="docs/assets/icon.png" width="104" height="104" alt="">
</p>

# The Only SSH

Run a command, inspect a server and edit a remote file in the same window. The Only SSH is a desktop SSH and SFTP client for Mac, maintained by [010228lxz](https://github.com/010228lxz). It works without a project account or subscription.

**[Download the Mac beta](https://github.com/010228lxz/the-only-ssh/releases/download/v0.9.7/TheOnlySSH_0.9.7_universal.dmg)** · [Watch the demo](https://010228lxz.github.io/the-only-ssh/) · [Explore features](https://010228lxz.github.io/the-only-ssh/#why) · [Changelog](https://010228lxz.github.io/the-only-ssh/changelog.html) · [Privacy](https://010228lxz.github.io/the-only-ssh/privacy.html) · [Feedback](https://github.com/010228lxz/the-only-ssh/issues/new)

![The Only SSH showing a shell, a remote Python file and Linux resource usage](docs/assets/main-dark.png)

## Overview

| Task | What you can do |
| --- | --- |
| [Connect](#connect-to-a-server) | Import SSH config entries, use a jump host or open a one-off session with Quick Connect. |
| [Organize terminals](#organize-your-terminals) | Split a terminal, move it into a separate window or save the layout as a workspace. |
| [Spot errors](#highlight-terminal-output-and-logs) | Highlight matching text across terminals and logs. Try a preset or preview your own regular expression. |
| [Manage remote files](#browse-and-edit-remote-files) | Browse two locations side by side, compare changes and review a folder sync before applying it. |
| [Inspect a server](docs/assets/server-tools.png) | Check Linux resource usage without installing an agent and open Docker logs beside your shell. |

[Highlights](docs/assets/highlights.png) · [Dual-pane SFTP](docs/assets/dual-pane.png) · [File comparison](docs/assets/file-compare-dark.png) · [Folder comparison](docs/assets/folder-compare.png) · [Light mode](docs/assets/main-light.png)

Screenshots show the production interface with simulated server data and macOS window controls.

## Install

**[v0.9.7 Mac public beta](docs/release-0.9.7.md)** runs on Apple silicon and Intel Macs with macOS 11 or later. Both use the same universal disk image. Windows downloads are coming soon. [Build from source](#build-from-source) for development.

The Mac beta is ad-hoc signed and has no Apple notarization. macOS may block it from opening. The updater signature is separate from Apple code signing.

1. Download the DMG and compare its SHA-256 checksum with the [release notes](https://github.com/010228lxz/the-only-ssh/releases/tag/v0.9.7).
2. Quit any running copy of The Only SSH. Open the DMG and drag the app into Applications.
3. Eject the disk and launch the app from Applications. Beta updates require a manual install.

## Connect to a server

### Quick Connect

On Welcome, enter `alex@server.example:2222`, `alex@[2001:db8::1]:2222`, `ssh://alex@server.example` or `ssh -p 2222 alex@server.example`. Select **Quick Connect** or press Enter to review the address and choose authentication. You can also open Quick Connect without entering a destination. Other SSH options and remote commands are unsupported. Pasted commands are never executed.

**Connect once** keeps the connection profile in memory while its terminals are open. Turn on **Save as a host** to keep it. Temporary profiles stay out of Recent and cannot be saved in a workspace. Session recovery pauses while temporary terminals are open. Trusted fingerprints are still recorded after confirmation. Quick Connect is not a private browsing mode.

### Saved connections and importing

1. Choose **New Connection**. Enter the hostname, port, and username, or choose **Import from ~/.ssh/config** and then **Use in form**. New profiles leave **Remember** off until you enable it.
2. Choose **Password**, **Private Key**, **Agent** or **Interactive**. For an encrypted key, enter its passphrase. The Only SSH supports Ed25519, ECDSA, and RSA keys. **Agent** uses the local SSH agent. Leave the socket blank for the system default or enter a custom socket path, such as your 1Password agent socket. Agent forwarding stays off.
3. Select **Save and Connect**. Compare the host key fingerprint with one obtained independently from your administrator or server console. Select **Trust and connect** only after they match.
4. Use **+** to open another terminal on this host, choose a different host or start a local shell. If the connection drops, choose **Reconnect** to reuse the tab.

After a successful connection, a blue and teal wave reveals the terminal. For **Restore session** and recent hosts, the wave starts at the selected row. Turn on **Reduce Motion** in your operating system to open the terminal directly. Automatic retries and split panes open directly.

If a saved host key changes, The Only SSH pauses the connection and shows both fingerprints. Verify the new key before replacing the saved one. The SSH config importer understands aliases and `Include` directives. For `ProxyJump`, use a saved alias for each hop, in order. To save several profiles without connecting, select the hosts and their gateways, choose a destination group and click **Import selected**. The app saves gateways first. Existing profiles and unresolved routes appear in the list with their status. For a literal address, a user override or a nonstandard port, save a separate gateway profile and select it under **Connection options**. The importer does not run `ProxyCommand`.

For direct import, choose **Import SSH Config** on Welcome, in Hosts or from the command palette. An alias without a User directive uses your local account name when available. Review the username before importing. If the app cannot determine a username, choose **Use in form** to enter it. **Select available hosts** skips incomplete entries and any hosts that depend on an unavailable gateway. **View imported hosts** shows the new profiles immediately. **Show all hosts** clears the selection. When you import from an edited connection draft, Done returns to the draft instead.

### Keyboard-interactive sign-in and MFA

- Choose **Interactive** when the SSH server prompts for credentials itself, including password and verification code sequences.
- If your server requires a password, private key or agent first, choose that method and turn on **Continue with keyboard-interactive MFA**. The server decides whether another factor is required. This option cannot enforce MFA on a server that accepts a single credential.
- Check the account and server above each prompt, especially when using jump hosts. The server controls the prompt text and which answers are visible. Never supply a local private key passphrase to a remote prompt.
- The app does not save challenge responses. Saving an interactive or MFA profile turns off Remember and removes a previously remembered credential for that profile. Manual reconnect is required for these profiles and routes.
- Press Escape or Cancel to abandon a challenge. A server has up to two minutes for the prompt exchange and may disconnect earlier. Reconnect with a fresh code if it expires.

### Edit a saved connection

Click the pencil beside a saved host on the welcome screen, in the sidebar or in **Settings → Connections**. With the sidebar hidden, click the address in the status bar. You can also open Search and type `edit` followed by the host name.

In the [connection editor](docs/assets/edit-connection.png), choose **Save Changes** to update the profile without opening a terminal. If you enter a new password or passphrase, choose **Save and Connect** to verify it. The app stores it only after successful authentication and only when you enable **Remember**.

### Connection options

- **Jump hosts** — Add up to four saved hosts in connection order. Each hop uses its own credentials and host-key check. A missing or failed hop stops the connection. Remove a hop by clicking its name in the route.
- **Editing a host** — You can rename a profile while using it. To change its address, port, username or jump route, finish any pending connection attempts and close every tab using that profile, including disconnected panes and sessions that use it as a jump host.
- **Reconnect after network loss** — Opt in per host. Retries start after 2, 4, 8, 16 and 32 seconds, pausing while offline or while editing a file. A credential or trust prompt requires a manual reconnect. **Stop retry** cancels recovery. Ending a shell normally leaves it closed.
- **Attach to tmux on login** — Enter a simple session name such as `work` to create or reattach to that session. The server must have `tmux` installed. Leave the field empty for the normal login shell. Reconnecting starts a fresh SSH transport. Restart transfers and any tunnels without **Start on connect** separately.

If the server is unreachable, check the step and error in the connection sheet. A TCP failure happens before authentication. On macOS, error 65 can indicate a routing problem or blocked local-network access. Check the network and VPN, then review **System Settings → Privacy & Security → Local Network** and reopen The Only SSH.

## Organize your terminals

On macOS, press **⌘,** to open Settings. Use **File** to start a connection or local terminal and **View** to split a terminal or open SFTP.

Press **Ctrl+Tab** or **Ctrl+Shift+Tab** to switch sessions and focus the tab strip. Use **←** and **→** to browse tabs, then **Return** or **Space** to select one. Press **Esc** to return to the active terminal or file list. The active terminal exposes its output to screen readers while background terminals stay quiet.

The tables in this guide show the default shortcuts. You can change them in **Settings → Shortcuts**.

| Action | macOS | Windows |
| --- | --- | --- |
| Search hosts, commands, settings and the current remote folder | ⌘K | Ctrl+Shift+K |
| Search the focused terminal and its scrollback | ⌘F | Ctrl+Shift+F |
| Open another terminal to the right | ⌘D | Ctrl+Shift+D |
| Open another terminal below | ⇧⌘D | Ctrl+Alt+Shift+D |

Click **Search** or use the command palette shortcut. Start typing, press ↓ to browse, or leave the field empty for two seconds. Available filters separate from the field as droplets and merge back when you type. The animation uses WebGL2 and respects reduced motion. Without WebGL2, the filters appear as round buttons.

**Hosts** lists saved connections, **Commands** lists actions, **Files** searches the current remote folder and **Library** includes sessions, snippets and workspaces. When several categories match, select a chip above the results to narrow the search.

Use ↑ and ↓ to select a result, Tab or → to accept a suggestion and Enter to open it. Escape clears the text, removes the active filter and then closes the palette on successive presses. A folder result opens that folder. A file result selects the file for review.

Terminal search supports whole words, match case and case-sensitive regular expressions. Enter and Shift+Enter move between matches.

Choose **Local Terminal** on the welcome screen or in the **+** menu to open your Mac’s default shell or Windows PowerShell. The command palette also offers **Split Right · Local Terminal**. Local panes support search, snippets and workspaces. SFTP and monitoring are available in remote panes.

New connections open with a full-height terminal unless the current session has SFTP docked. Select **SFTP** or **Monitor** in the title bar to show these tools for the focused session. Choose **Split terminal** to open a new shell alongside the current one.

To rearrange running sessions without losing scrollback, drag a terminal tab or a pane header.

- Drop on a highlighted left, right, top or bottom edge to split the destination. Dragging a whole tab keeps its panes together.
- To reach another tab, hover over it briefly, then move to the desired pane. Drop a pane header in the center to swap the two panes.
- Drag a pane header to the tab bar to give it its own tab in the same window. Drag tabs along the bar to reorder them.
- Drag a tab or pane header outside the window or onto **Move tab to new window**. Clicking that button moves the entire tab, including its splits. The shell and scrollback stay live. SFTP stays in the main window. Close the floating window or select **Return to main window** to bring it back.
- Press Escape to cancel a drag. Drag a divider to resize the panes, or double-click it to center the divider.

Select **Hosts** on the top bar to browse your library before connecting. With a session open, use the sidebar to switch between **Hosts**, **Workspaces**, **Snippets** and **SSH Keys**. Select a terminal tab to return to your shell. The library tab remembers the last page you visited.

Use **Hosts** to search names, groups and addresses, switch between cards and a list, or filter by **Favorites**, **Recent** or **Connected**. Star a profile in Hosts or on Welcome to pin it on this device. Welcome shows up to six entries across groups, starting with favorites and recent hosts. **View all hosts** opens the complete list. Click a host to connect or its pencil to edit. **New group** moves one or more selected hosts into a new group. To move a host later, edit its **Group** field. A group disappears when its last host moves out.

Use **+ → Edit SSH Config** to open your local SSH configuration.

- Choose **New Snippet** to save a single-line command such as `journalctl -u {{service}} -n {{lines}}`. You can group commands into folders. Values are substituted literally, so check quoting in the preview. **Insert into Terminal** pastes the command without sending Enter. Keep secrets out of snippets.
- Choose **Workspaces → New workspace** to capture the current tabs, pane arrangement, focused terminal, SFTP folders, view modes, split heights and Follow Shell settings. Reopen the layout from the welcome screen, sidebar or command palette. Existing sessions stay open. Each saved pane connects afresh and may prompt for authentication or host verification. Running processes and terminal history are outside the saved layout.
- If a shell reports its working directory via OSC 7, the workspace remembers that path separately. **Insert cd** pastes a quoted command for review. Press Enter to change into that folder.

### Restore the previous session

Leave your tabs open when quitting. On the next launch, **Restore session** reopens the saved tabs, splits, focused pane and SFTP folders. Floating windows return as tabs. Each pane starts a fresh connection or local shell, with the usual authentication and host verification prompts. The app waits for your choice before reconnecting. If a destination or jump route changed, open it manually.

Layout recovery is on by default. The snapshot excludes passwords, terminal output and running processes. Closing the last tab or choosing **Forget previous session** clears the snapshot. Turn off **Settings → Connections → Remember session layout** to clear it and stop recording new layouts.

## Customize appearance and shortcuts

Open **Settings → Appearance** to choose Follow system, Light, Dark, Pure black (`#000000`) or Frosted matte glass. The glass effect depends on the window material available on your desktop. The app uses opaque surfaces when the system requests reduced transparency or higher contrast.

Use the left and right arrow keys to move between Settings sections while the section selector has focus. In **Terminal options**, drag either slider or use the arrow keys for small adjustments. The preview and open terminals update as you adjust the values.

Turn off **Sync terminal theme with app** to choose a separate theme for the terminal background, text, cursor and ANSI colors. For example, pair [Frosted matte glass with a Pure black terminal](docs/assets/settings.png). Linking the two again preserves the independent terminal choice for later.

Under **Terminal options**, enter a locally installed monospace font, set line spacing from 1.00× to 2.00× and choose 30–100% background opacity. Changes also apply to floating terminals. **Reset terminal options** keeps your font size and imported schemes.

Use **Import JSON** to load one xterm or Windows Terminal color scheme of up to 64 KiB. Try [Deep ocean](docs/deep-ocean.json). The file needs hex `background` and `foreground` colors. You can also supply the ANSI colors, cursor and selection. Importing or choosing a scheme turns off theme sync. To delete an imported scheme, select it and click the trash icon.

The font controls apply immediately to all terminals. Choose 9–40 px, or reset to 16 px. On macOS these commands also appear in **View**.

| Action | macOS | Windows |
| --- | --- | --- |
| Increase Font Size | ⌘+ or ⌘= | Ctrl++ or Ctrl+= |
| Decrease Font Size | ⌘− | Ctrl+- |
| Restore Default Font Size | ⌘0 | Ctrl+0 |
| Toggle Live Broadcast | ⇧⌘B | Ctrl+Shift+B |
| Search command history | ⇧⌘R | Ctrl+Shift+R |

In [**Settings → Shortcuts**](docs/assets/keybindings.png), search by action or key combination. Select a binding and press the new keys, Backspace to clear it, or Escape to cancel. If another action uses those keys in the same context, the warning identifies it. Use the reset arrow beside one action or **Reset all** for every shortcut.

### Highlight terminal output and logs

Open **Settings → Highlights** and choose a preset or **New rule**. Try the Errors preset with `ERROR request failed` in **Test text**. Choose a foreground or background color, bold or underline, then click **Add rule**. Use **Save rule** after editing. The preview uses the current terminal colors and shows the rule you’re editing. Highlighting starts off.

- Rules apply to the terminal, Live Tail and the Docker and Services log viewers. Choose **Global**, a saved host or an open tab including its split panes. A tab rule follows its anchor pane if you rearrange splits and expires when the tab closes.
- Use a JavaScript regular expression without surrounding slashes. Matches are global within each line. **Ignore case** and **Unicode** enable the `i` and `u` flags. Empty matches are ignored. Move a rule up to give it priority where matches overlap.
- **Export JSON** saves global and host rules. **Import JSON** appends validated rules from a file up to 64 KiB. Host rules reference local profile IDs. Choose a new scope after importing if the host is unavailable. Tab rules and test text are temporary.
- Highlighting changes only the displayed text style. It leaves copied text and terminal control sequences intact and skips the alternate screen used by many full-screen applications. It operates on the visible portion of wrapped lines.
- Use up to 32 rules with patterns of at most 256 characters. Lines over 4,096 characters are skipped. A worker limits matches per line and pauses slow patterns with a warning. Simplify the expression and save the rule to retry.

## Work in a session

- **Terminal** — Drag to select text or double-click a word to copy it automatically. Right-click in the destination pane to paste. Selecting text replaces the system clipboard, including when you select sensitive output. You can also use ⌘C and ⌘V on macOS or Ctrl+Shift+C and Ctrl+Shift+V on Windows. Ctrl+C copies selected text. With no selection it sends an interrupt to the remote process.
- **Files** — Navigate with the tree, breadcrumbs or Back and Forward buttons. Double-click a file to download it. Use **Upload**, **Upload → Upload Folder**, or drop files onto the file panel. The destination is the folder shown in the breadcrumb bar. When an upload finishes, the destination refreshes if you're still viewing it.
- **Conflicts** — Choose whether to overwrite or skip matching files. If another process creates a destination during a transfer, The Only SSH asks before retrying. A folder retry starts the whole transfer again. **Keep existing** preserves files already copied. Overwriting a remote file requires permission to create a temporary file in the same folder and preserve the destination’s permissions. If either step fails, the original stays in place.
- **Transfers** — Open **Transfers** to check progress, inspect skipped files, cancel a task, or clear completed entries. For a failed direct upload or download, expand **Review and retry** to check both paths and copy the local path. Reconnect the original saved profile if needed. The retry restarts from the beginning and asks again about conflicts. The list lasts until you exit the app. See the [0.9.1 release notes](docs/release-0.9.1.md) for limits. Recursive transfers skip symbolic links within the tree. Downloads also skip special files such as pipes and device nodes. If a file’s reported size changes during a transfer, retry once the file is stable. Size checks cannot detect edits that leave the size unchanged. New uploads and ZIP results request owner-only file access (`0600`), as do downloads on macOS.
- **Monitor** — The Only SSH samples Linux metrics about every two seconds. If monitoring fails or goes silent for 15 seconds, the app clears stale readings and retries with increasing delays of up to one minute. A background scan measures top-level directories roughly every 30 seconds and sorts them by size. **Used** is the directory’s size on its filesystem. **Free** is space available on that filesystem, so several directories may show the same free space.

Use **Focus terminal** in the title bar or command palette to hide both the sidebar and docked files. **Restore layout** brings back the previous panels and divider sizes.

Drag the dividers to resize the sidebar, file tree, and terminal. **Settings** lets you switch themes, rename connections, remove saved hosts, and check for releases.

### Broadcast a command

With at least two connected SSH terminals, choose **Broadcast** in the sidebar or **Broadcast Command** in the command palette. Select the target panes and enter a single line. **Review command** shows the exact text, accounts, addresses, tabs and panes. Local shells are excluded.

Check that every target is at an empty shell prompt before sending. The final button writes the command and presses Enter in each selected terminal. A reconnected pane requires a fresh review. **Queued** means the SSH worker accepted the input. The remote shell may still be waiting to receive or execute it. Check each shell for its output and exit status before retrying a partial failure.

### Broadcast live input

Turn on **Production** when creating or editing a connection to mark it with a **PROD** badge. Confirm production targets separately before a Dashboard command, a one-command broadcast or live input. This setting applies to the selected profile. Other profiles for the same server and commands typed into a single shell are unaffected.

Press **⇧⌘B** on macOS or **Ctrl+Shift+B** on Windows from an SSH terminal. Select the other shells to include and choose **Enable**. An amber broadcast icon marks each participating split pane. Click the terminal count below the panes to see all recipients, including those in other tabs. You can type from any selected pane. Each key goes to all selected shells, including Enter and any passwords you type. Verify every prompt first. Multi-line clipboard pastes are blocked while live.

Press the shortcut again or click **Stop** to switch off immediately. The shortcut can re-enable a non-production group while the selected sessions remain connected. Stopping a production broadcast clears its selection. Leaving the window, switching to an unrelated terminal, detaching a target or losing a connection stops live input and clears the group. Local shells and floating windows are excluded from live input. To change the binding, open **Settings → Shortcuts** and search for **Toggle live broadcast**.

## Multi-server workspace

Under **Manage**, choose **Dashboard** for an overview or **Server Tools** to work with a session. You can also open individual tools from the command palette.

### Host groups and collected results

Filter **Dashboard** by group to see connection state, CPU, memory, disk and one-minute load. The table reuses Monitor readings and alert thresholds. Opening the dashboard makes no new connections. Click the arrow in a row to connect or return to the open terminal.

Choose **Run command** to select one session per connected host in the group. Adjust the selection, enter a single command and review the exact command and accounts. Commands that match common destructive patterns need an extra acknowledgement. Always check the command yourself.

Each command runs in a separate non-interactive shell in the account's login directory. Up to four hosts run concurrently. Results show stdout, stderr and exit code for each host. Each job stops collecting after 30 seconds, 512 KiB of stdout or 64 KiB of stderr. Closing the command dialog or cancelling jobs closes their SSH channels. A process may continue running on the server.

### Read-only Git inspector

On a connected server, choose **Server Tools → Git**. Start with the shell directory reported by OSC 7, choose the SFTP folder or a bookmark, or enter an absolute path. **Inspect** reads the branch, ahead/behind counts, working tree status, recent commits, stashes and remote names. Select a staged or working tree change or a commit to see its patch. The inspector uses the server's Git installation and skips submodules.

### Command history

Choose **Server Tools → History** or press **⇧⌘R** on macOS or **Ctrl+Shift+R** on Windows. Turn on saving individually for each host. History is off by default and stays on this device in plain text, with a combined limit of 1,000 entries. Changing a saved host's address, username, port or jump route clears its history and turns saving off. Deleting a profile clears its history too.

History reads the visible command when you press Enter in the main window. It uses OSC 133 shell markers when available and otherwise recognizes simple prompts. Wrapped commands, leading spaces and common secret patterns are skipped. Capture may miss commands or include sensitive text. Add phrases to ignore or leave saving off for sensitive sessions.

Search this host, the current folder when known, or all hosts. Results show usage count, time and exit status when available. **Insert** puts a command in the active terminal without submitting it. Turn off live broadcast first. Clear history for the selected scope from the same view.

### SSH key manager

Open **Library → SSH Keys** to generate an Ed25519 or RSA key or import an OpenSSH private key in either format. Supply the existing passphrase for an encrypted import or choose a new passphrase for an unencrypted key. The app saves an encrypted copy in its local keys directory and leaves the original alone. Select a managed key under **Private Key** when editing a connection.

Check the fingerprint and copy the public key, or choose a connected account and review **Install on server**. Confirming grants access to the holder of the private key. Installation appends the public key to `~/.ssh/authorized_keys` if absent and sets permissions to `700` on the folder and `600` on the file.

## Server tools

On a connected remote terminal, open **Server Tools** from the sidebar. The header identifies the session that will receive each action. Click or drag the selection between tabs, or use the arrow keys when the controls have focus. The sidebar uses Up and Down. Server Tools and the authentication choices use Left and Right. Press Escape to return to the terminal. The command palette also opens each tool directly.

| Tool | How it works |
| --- | --- |
| Local tunnel | Forward a port on `127.0.0.1` to a destination reached from the server. For example, use local port `8080` to reach `127.0.0.1:80` on the server. |
| Remote tunnel | Request a server loopback port that forwards to a port on this computer’s `127.0.0.1`. Check the server’s `GatewayPorts` policy, which can override the requested bind address. |
| Dynamic tunnel | Point a local SOCKS5 client at `127.0.0.1` and the chosen port. Supports TCP CONNECT. Other users on the same machine can use this listener. |
| Docker | Filter containers by name, ID, image or status. Read the latest 150 log lines or confirm a start, stop or restart. |
| Services | Filter loaded systemd service units. Read their latest 150 journal lines and confirm changes. |
| Alerts | Set CPU, memory or disk thresholds by host. Clear a field to disable it. In-app alerts fire on crossing the threshold, at most once per minute per metric. Recent alerts stay in memory while the app is open. |

**Saved tunnels.** Enter the forwarding details and a profile name, then choose **Save profile**. Start a saved profile manually or enable **Start on connect** for future connections and reconnects. The app checks the destination, login and jump route before starting. A second tab can share a running listener. Changed routes and port conflicts appear beside the profile.

Tunnels belong to the SSH session that opened them. **Stop** closes a tunnel and its clients. Editing or deleting a profile leaves the current tunnel running. Forwarding requires permission on the SSH server.

**Live logs.** In **Docker** or **Services**, open a log to refresh its latest 150 lines every two seconds. Search, step between matching lines, choose **Matches only** or filter by severity keywords. **Pause** suspends reads. **Follow** scrolls to the latest line. A busy service can write more than 150 lines between reads. Docker and systemd tools run with the SSH user’s permissions.

**Desktop notifications.** In **Alerts**, save any CPU, memory or disk thresholds, then turn on **Resource thresholds** or **Unexpected disconnects** for this host. Both options start off. The server name may appear on your lock screen. A normal logout or closing a tab stays quiet. Use **Send test** to check your operating system’s notification settings.

Click the CPU graph in **Monitor** to inspect processes. Select a directory in **Directory Usage** to browse it in SFTP.

## Optional folder sync

Sync is off by default. In **Settings → Connections → Folder Sync**, choose a folder in iCloud Drive or another shared location. **Publish to Folder** writes `the-only-ssh.sync.json`. On another device, select the same folder, review the preview and choose **Apply to This Computer**. Use **Refresh** to read subsequent changes. Publishing again replaces the shared snapshot after confirmation.

The file contains the app theme, sidebar width, editor preference and a list of direct hosts with names, groups, addresses, ports and usernames in plain text. Choose a trusted folder. Terminal theme and linking preferences, font size and shortcuts stay on each device. Passwords, private keys, key paths, trust decisions, routed hosts, snippets and automatic commands stay local. Applying adds missing profiles as password-prompt connections, preserves existing hosts and never connects automatically. Configure private keys locally if needed. **Disconnect** forgets the folder and leaves the shared file in place.

## Browse and edit remote files

Click **SFTP** in the titlebar to toggle the file browser. Use the arrow beside it to dock the browser, open a dedicated tab for the focused session or hide the browser. The file toolbar’s **×** hides the browser. The **×** inside the preview closes only the inspector. Closing an SFTP tab keeps its SSH session and transfers running. Reopen the browser to return to the same folder and draft. Save your work before quitting the app.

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

### Transfer between two panes

Choose **Dual pane** in the SFTP toolbar, either in the dock or in a tab. The left side starts at your local home folder and the right side starts at the open server folder. Each source menu offers **Local** and connected SSH sessions. Choose a server on at least one side.

Double-click a folder or enter its absolute path. Use the **…** menu beside each path to show hidden files, choose a local folder or follow a remote shell. Each pane keeps its own selection and settings. **Follow Shell** tracks the chosen session’s OSC 7 folder in that pane. In an SFTP tab, the sidebar tree and bookmarks navigate the focused server, or the opposite server when the local pane has focus.

Select files to reveal **Copy** and **Move** in the bottom bar. Check the arrow, host and destination folder before transferring. Select one item to see its properties button. Select a supported archive to browse it. The other pane keeps its selection when you switch sides.

| With a file list focused | Action |
| --- | --- |
| Tab | Switch panes |
| F5 or drag across | Copy the selection into the folder shown on the opposite side |
| F6 | Review the destination and confirm the move |

For copies, choose whether to overwrite or skip matching files when merging folders. Moves require unused destination names. Within one SSH session a move uses a server rename. Between sessions, regular files stream through this computer in chunks of up to 1 MiB without a local disk copy. Folder copies use private temporary storage, so leave space for the selected folders. Use **Transfers** for progress and cancellation. Successful transfers are grouped under **Completed**. Failed, skipped and cancelled transfers remain visible.

Moves between filesystems compare the copies in 1 MiB chunks before removing originals. **Keep originals** stops verification. Failed, skipped or cancelled copies leave originals in place. Cleanup removes files individually and only removes empty folders. An interruption during cleanup can leave some originals alongside the copies. Avoid changing either folder while a move runs.

Click **Dual pane** at the top left to return to the single-pane browser and its editor.

### Compare files and folders

In **Dual pane**, select one regular file on each side and choose **Compare files**. The two views scroll together vertically. Blue marks edits, green marks additions on the right and red marks removals from the left. Striped areas keep the next matching lines aligned.

- Press **F7** for the next change or **Shift+F7** for the previous one. Click a colored mark on the right edge to jump to that change. **Collapse unchanged lines** shortens long sections of matching text. **Ignore whitespace** affects matching only.
- The center arrows copy a change toward the side they point to. **Undo last merge** reverses the latest copy before you edit or save that side. Choose **Edit both sides** to type at the current change, then **Show changes** to compare again.
- Each side has its own Save button and revision check. A dot beside a file name means it has unsaved edits. Text editing is limited to UTF-8 files up to 1 MiB. Binary and larger files get a size and SHA-256 chunk comparison.

Choose **Compare folders** to walk both pane roots. If **Compare files** is showing, open the arrow beside it and select **Compare folders**. Expand **Scan options** to adjust content checks, ignored paths and skipped links. In the single-pane file menu, **Compare and Sync…** opens the same view with a local folder on the left. **Compare Local Folder…** remains available for a quick top-level check.

- Paths on the same row refer to corresponding items. A striped cell means the item is missing on that side. Click **Different** or double-click a paired file row to open the file comparison. Saving a file clears the old scan and its pending sync selections.
- The initial scan compares type, size and modification time. Matching metadata can hide edits. Enable **Compare contents** and scan again to check equal-size files by SHA-256 chunks. This can take time on a slow connection.
- Enter comma-separated ignore patterns such as `.git, node_modules, *.log`. Patterns match names or relative paths. A star matches any run of characters and a question mark matches one character. Hidden entries are included unless excluded. Links are skipped. Uncheck **Only differences** to browse the tree.
- Scans stop at 10,000 paths or 64 folder levels. Choose smaller roots or add exclusions if a scan exceeds these limits. An incomplete scan cannot create a sync plan.

### Review synchronization

1. Select an action beside a difference. **Copy →** uses the left item as the source. **Copy ←** uses the right item. A folder action includes its scanned children. **Copy filtered** selects eligible rows in the filtered list. Selections remain when the filter changes. Type mismatches require manual review.
2. Choose **Review sync**. Check the roots, relative paths, destination sides, overwrites, new folders, bytes to copy and any deletions. The review includes missing parent folders. **Back** lets you change the plan without writing files.
3. Confirm permanent deletions separately and choose **Apply plan**. The app checks selected files against their reviewed contents before writing and again as it works. It removes only explicitly planned entries and deletes directories only when empty. A change, error or cancellation can stop the plan after earlier actions have completed. Use **Transfers** to cancel an active file transfer. Scan again before retrying.

### Browse archives

Double-click a ZIP, TAR, TAR.GZ, TGZ, TAR.BZ2, TAR.XZ or GZ file or choose **Browse archive**. A remote archive downloads first. The app expands it in private temporary storage on this computer and removes that storage when you close the browser. Allow space for the archive, expanded contents and any extraction in progress.

Use the breadcrumb buttons to move between folders. Click a file name to preview up to 64 KiB of text. Check individual entries or folders and choose **Extract selected…**, or use **Extract all…**. Choose a parent folder and a new folder name on the same computer or server as the archive. Extraction preserves relative paths and refuses to overwrite an existing destination. Plain gzip opens as a single file.

Browsing limits include 512 MiB of input and expanded file data, 10,000 entries and a 200-to-1 expansion ratio. Unsafe paths, links, and archives exceeding the limits are rejected.

### Quick Look and editing

- **Space** previews UTF-8 source and text including Markdown, JSON, YAML and configuration files. It also displays PNG, JPEG, GIF and WebP images up to 4 MiB. Download other binary documents to view them locally. Drag the preview’s left edge to resize it or use the expand button to fill the file area.
- **Live Tail** follows the last 200 lines and new output with `tail -F`. Select up to four files in the same directory and choose **Live Tail** to see them together. Pause to read while the buffer continues collecting lines. Open **Filters** for include and exclude regular expressions, or click a line for formatted JSON and local time when available. The buffer holds up to 50,000 lines or about four million characters. **sudo** uses non-interactive elevation and cannot prompt for a password.
- Hiding the pane stops the stream. Reopening or reconnecting reads a fresh tail, so busy logs can have gaps. If a single stream cannot start, the viewer falls back to an SFTP snapshot of the last 64 KiB every two seconds with backoff on errors. The footer identifies that mode. Large text files have a read-only preview. Editing is limited to complete UTF-8 files up to 1 MiB.
- **Edit** opens the built-in editor. A dot marks unsaved changes. The Only SSH checks the remote revision and preserves the owner, group and permission bits when replacing a file. Replacement uses a temporary sibling and a backup rename, so the directory must be writable. A lost connection during replacement can leave a `.the-only-ssh-*.bak` file.
- **Keep local draft** → **Enable recovery** saves that editor’s changes in plain text on this device. Avoid enabling this for secrets. Choose **Keep & Close** to resume later from **SFTP → Local drafts** on the same connection. You can read, copy or delete saved drafts offline in **Settings → Connections**, even after removing the host. Folder sync excludes drafts.
- If the remote file changed, compare **Server now** with **Your draft** side by side. Select an arrow to copy a server change into the draft. Large differences may appear as a single block. **Reset merge** undoes the choices in this comparison. Choose **Edit merged draft**, review the result, then **Save** to check the revision again and upload.
- The external editor button opens a temporary copy in **VS Code**, **Cursor** or a selected editor. Confirm **Open and Sync** to upload saved changes automatically. Wait for the save confirmation before stopping sync. Stopping removes the temporary copy. Only open files from trusted sources in an external editor.
- **Get Info** synchronizes an octal mode with read, write, execute, setuid, setgid and sticky checkboxes. Expand **Special permissions** to adjust the extra bits. Under **Ownership**, pick an owner and group from the server’s account lists when available or enter numeric IDs. With several items selected, a mixed checkbox means permissions differ. Checkbox changes leave untouched bits alone. Entering an octal mode replaces all bits.
- For folders, choose files, folders or both under **Apply to**. Review the counts and sample paths before confirming. Recursive previews stop at 10,000 entries and skip symbolic links. Stopping a running change leaves completed updates in place. The server enforces permissions and the editor reports partial failures.

### Remote search

Click the magnifying glass in SFTP or type **/** at the start of the command palette. Choose the current folder or a bookmark, then search by name or content. Use a filename fragment or glob. Open **Filters** for regular expressions, include and exclude globs, and case matching. Select a result to reveal the item in SFTP. Content results include a line number and preview.

Search runs at reduced priority using `find` for names and `rg` or `grep` for content. It skips `.git`, stops at 1,000 results or 30 seconds, and can be stopped early. These features need remote shell access and compatible Unix tools. Search and Live Tail share a limit of four simultaneous channels per SSH session.

### Folder navigation and transfers

- Enable **Follow Shell** to follow directory changes reported by the focused shell through OSC 7. For other shells, use the breadcrumb menu’s **Go to Folder**. **Insert cd in Terminal** pastes a quoted command for review. Press Enter to run it. Use the same menu to bookmark a directory for this host.
- **Copy to Server** copies to the displayed folder of another connected session. File-only selections stream between sessions. Selections that include a folder use a private temporary directory on this computer. Copies and duplicates preserve ordinary read, write and execute permissions for files and folders when reported by the source. They omit setuid, setgid and sticky bits. Copies and ZIP operations stop on existing destinations. Multi-item operations can leave already completed items in place.
- **Compress to ZIP**, **Compress to TAR** and **Extract ZIP** use local staging and upload the result. Extraction rejects symlinks and unsafe names and allows up to 10,000 entries and 512 MiB of expanded data.
- **Resume Download** appends to an existing partial local file that you select. The Only SSH compares the first and last 64 KiB of the partial file with the corresponding remote bytes. Only resume a trusted partial copy. The middle of the existing data is unchecked. Standard cancelled downloads remove their temporary files.
- **Compare Local Folder** lists differences in names, types, sizes and modification times at the top level. It does not compare file contents or change either folder.

## Local data

| Data | Location |
| --- | --- |
| Saved connections | `hosts.json` in `%APPDATA%\The Only SSH` on Windows or `~/Library/Application Support/The Only SSH` on macOS |
| Managed OpenSSH key pairs | `keys` beside `hosts.json`, with passphrase-encrypted private keys |
| Trusted server fingerprints | `known_hosts.json` beside `hosts.json` |
| Remembered passwords | Windows Credential Manager or macOS Keychain under the service name `The Only SSH` |
| Themes, font size, shortcuts, recent and favorite host IDs, layout, plain-text snippets, bookmarks, alert thresholds, workspace paths, sync and update folders | Local storage in the app’s WebView |
| Font and spacing preferences, imported color schemes, notification choices and saved tunnel profiles with routes and port numbers | Local storage in the app’s WebView, excluded from folder sync |
| Previous session layout with connection addresses, usernames and folder paths, plus any plain-text file drafts you enable | Local storage in the app’s WebView |
| SSH config backups | The ten most recent `config.bak-*` files beside `~/.ssh/config` |

### Upgrading from the shared LinuxSSH folder

Starting with 0.8.2, The Only SSH uses a separate folder and credential service. Close LinuxSSH and older versions before first launch. If shared data exists, review the counts and choose **Import a copy** to retain saved profiles, jump routes, trusted server fingerprints and managed key pairs. Only import fingerprints from a trusted installation. External key files and the system SSH config stay in their original locations. Remembered passwords and passphrases stay in the original credential store. Enter them again and turn on **Remember** if desired.

**Start fresh** skips this one-time import after confirmation. This choice creates an empty connection list. Existing WebView preferences, drafts and workspaces are separate and are not erased. If import fails, repair the indicated source file and retry. No existing destination is merged or replaced. See the [0.8.2 release notes](docs/release-0.8.2.md) for recovery and packaging checks.

The Only SSH saves a remembered password or key passphrase after successful authentication. If saving the credential fails, the connection stays open and you’ll see a warning. If an old credential cannot be removed, the app reports the error and leaves the saved profile unchanged. Removing a saved connection also removes its stored credential and closes its sessions. If the connection list cannot be parsed, the app reports the error and backs up the damaged file before a later save.

## Build from source

Use Node.js 22.12 or later, npm, and stable Rust. The React and TypeScript frontend runs in Tauri 2. The Rust backend uses `ssh2` with vendored OpenSSL.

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

The Only SSH is an independent fork of [LinuxSSH](https://github.com/majorOUC/LinuxSSH). The [MIT License](LICENSE) covers the original LinuxSSH code and the maintainer’s original contributions to this fork.

- LinuxSSH © 2026 [wangmengzhe (majorOUC)](https://github.com/majorOUC). See the [upstream license](https://github.com/majorOUC/LinuxSSH/blob/main/LICENSE).
- Original contributions to The Only SSH © 2026–2027 [010228lxz](https://github.com/010228lxz).

Keep both copyright notices and the MIT permission notice when redistributing copies or substantial portions of the MIT-licensed software.

### Third-party components

Third-party code and assets retain their own licenses. The project’s MIT grant does not replace those terms.

- **React Bits** by David Haz provides the basis for the desktop [BranchedMenu](src/components/BranchedMenu.tsx) and the website’s [Gradient ASCII, Decrypted Text and Folder effects](website/README.md). Its [MIT + Commons Clause terms](docs/react-bits-license.txt) allow integration into an application or website and restrict standalone redistribution of the components.
- **Liquid Glass, UI SDK, Hugeicons and other bundled assets** are covered by their respective [third-party notices](public/liquid-glass-notices.txt).
