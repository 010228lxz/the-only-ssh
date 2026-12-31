## The Only SSH 0.9.5 · Public beta

**[Download for Mac · Universal DMG · 20.3 MB](https://github.com/010228lxz/the-only-ssh/releases/download/v0.9.5/TheOnlySSH_0.9.5_universal.dmg)**

For Apple silicon and Intel Macs running macOS 11 or later. Windows is coming soon.

**Before installing** — This public beta is ad-hoc signed. It lacks an Apple Developer ID signature and notarization, so macOS may block it from opening. The separate Ed25519 updater signature covers the download. This prerelease stays outside the regular update feed.

Open the DMG and drag The Only SSH onto Applications. Wait for the copy to finish, eject the disk, then open the app from Applications. [See the installation guide](https://010228lxz.github.io/the-only-ssh/#download).

SHA-256 for the DMG

    47855a4163565dfbfd58d55fa63089ca98536d955db3f5a0c831de7a4a937e43

[Watch the 29-second demo](https://010228lxz.github.io/the-only-ssh/) with simulated server data. Try connecting to a test host, opening SFTP below the shell and pressing Space on a source file. Check resource usage in Monitor or inspect Docker containers under Server Tools.

### Changes since 0.9.4

- Fixed the Favorites button position when accessibility settings increase contrast.
- Added the beta website, refreshed screenshots, a guided demo and a [privacy guide](https://010228lxz.github.io/the-only-ssh/privacy.html).
- Configured an Ed25519 public key for release builds. Local builds without a key can check for updates but cannot install them in the app.

### Feedback

[Report a bug or suggest a feature](https://github.com/010228lxz/the-only-ssh/issues/new). Include the app version, OS, CPU architecture and steps using sample data. Remove credentials and identifying details. [Report vulnerabilities privately](https://github.com/010228lxz/the-only-ssh/security/advisories/new).
