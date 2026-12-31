# The Only SSH 0.8.2 · Release candidate

## Upgrade notes

The Only SSH now stores its own profiles, trusted hosts, managed keys and remembered credentials. The first launch offers to copy data from the LinuxSSH folder. Close older versions first. Check the counts before importing. The copy preserves profile IDs for existing workspaces and changes managed key paths to the new directory. Separately chosen key files remain external. The system SSH config remains shared by design.

Remembered passwords and passphrases must be entered again. The original credential entries and source files remain untouched. Starting fresh leaves the original folder in place and does not clear existing WebView settings or drafts.

If you skipped import by mistake, quit both apps. Back up both folders. Rename the new **The Only SSH** data directory to an unused backup name and relaunch to see the prompt again. Keep any newly created profiles and keys backed up separately. The importer does not merge two sets of changes. Moving a folder does not move or remove OS credential entries. To revert a trial import, quit the app and restore the prior folder from backup. Earlier versions still use the original LinuxSSH data.

## Maintainer checks

- Verify the release commit includes all source files and test modules. Run CI from a clean checkout on macOS and Windows. The Windows key directory builder no longer requires an unused mutable binding.
- Run both dependency audits. The candidate uses ssh-key 0.7.1 with rsa 0.10.0 and crypto-bigint 0.7.12. The lockfile uses field-offset 0.3.8. Track upstream maintenance warnings for zbus_names, zvariant and zvariant_derive.
- Exercise first launch and upgrade with disposable profiles on both systems. Test a rejected import, a corrupted key pair, saved routes, an external key, managed key authentication, fingerprint changes and credential deletion. Verify the old app's data stays intact. Run the opt-in Linux SSH integration tests on a disposable server.
- Confirm the updater key and tag using the [signing guide](signing.md). Complete platform signing, macOS notarization and Windows publisher checks before signing the final updater assets. Build jobs upload artifacts only.
- Test a browser download on clean machines, including both Mac architectures, Windows installation and the portable executable. Check the signed update from a previous version and confirm a signed-out user can access the configured public feed. Run the macOS smoke workflow against the final release. It checks the app signature and Gatekeeper assessment before using Launch Services.
