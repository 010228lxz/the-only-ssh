# Signing The Only SSH updates

The release maintainer controls an Ed25519 key pair. Only the public key belongs in builds. Keep the private key outside the project, away from build runners and release artifacts. A user who installs a build without a pinned key must install a configured build manually before receiving signed updates.

## Configure the build

1. Use an Ed25519 private key in PKCS#8 PEM format. For a new key, generate it on a trusted signing machine with OpenSSL 3. The example below prompts for a passphrase and uses a new directory to avoid replacing an existing key.

   ```sh
   umask 077
   mkdir "$HOME/the-only-ssh-signing" &&
     openssl genpkey -algorithm ED25519 -aes-256-cbc -out "$HOME/the-only-ssh-signing/update.pem"
   ```

2. In a Bash session on the signing machine, read the passphrase without putting it in shell history and derive the public key. For an unencrypted key, omit the passphrase steps.

   ```bash
   key="$HOME/the-only-ssh-signing/update.pem"
   read -rs -p 'Signing key passphrase: ' THE_ONLY_SSH_KEY_PASSPHRASE
   export THE_ONLY_SSH_KEY_PASSPHRASE
   node scripts/sign-update.mjs "$key"
   ```

3. Set `THE_ONLY_SSH_UPDATE_PUBLIC_KEY` to the printed base64 value before building the app. For GitHub Actions, set a repository **variable** with that name. Both package workflows pass it to Rust at compile time. Set the same public value in the signing shell so the script can check the selected private key.

## Check the candidate

Run `node scripts/check-release.mjs` from the repository root. The check compares the npm and Cargo manifests, their lockfiles and the Tauri version. Both packaging workflows require a matching tag and a valid base64 Ed25519 SPKI public key for tag builds. Manual branch builds without a key remain available for development. A valid public key alone does not establish that the matching private key is available. Verify a signed update end to end before distribution.

## Sign a release

Build the packages with the same version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`. Use filenames without spaces for release assets. The packaging workflows remove spaces from the generated installer names. Finish platform signing and notarization first. Verify the artifacts and transfer the final unchanged bytes to the signing machine.

For example, to prepare release `v0.8.2`, run the following from the project root with the verified files in the current directory.

```bash
export THE_ONLY_SSH_UPDATE_PUBLIC_KEY='paste-the-public-value-from-the-build-here'
node scripts/sign-update.mjs "$key" v0.8.2 \
  TheOnlySSH_0.8.2_x64-setup.exe TheOnlySSH_0.8.2_aarch64.dmg TheOnlySSH_0.8.2_x64.dmg
unset THE_ONLY_SSH_KEY_PASSPHRASE
```

Attach each installer and its adjacent `.sig` file to the matching GitHub release. Each signature covers a UTF-8 message with four newline-terminated lines containing `The Only SSH update v1`, the exact tag including `v`, the asset filename, and its lowercase SHA-256 hex digest. The signature file contains base64 text. The updater obtains the digest from GitHub’s asset metadata or an attached `SHA256SUMS` file.

Changing the tag, filename, or package bytes requires a new signature. The updater only reads the release feed configured in [updater.rs](../src-tauri/src/updater.rs). Publishing to another repository requires changing that feed and its URL allowlist and shipping the new build to users.

## Public beta 0.9.5

The beta starts as a source-only GitHub prerelease. Keep the private key on the signing machine and back it up in secure storage. Compare its public value with the repository variable before signing.

1. Build from the release tag with the repository public key. The standard packaging workflows produce test artifacts. Do not publish those as signed installers.
2. Use a Developer ID Application identity for both Mac architectures, notarize and staple the app and disk image, and verify with Gatekeeper. On Windows, apply timestamped Authenticode signatures to the executable and NSIS installer, then check both signatures. Exercise installation and upgrade on clean machines.
3. Sign the three verified final installers following the instructions above, substituting 0.9.5 for 0.8.2 throughout. Upload the installers and their three adjacent signatures to the existing v0.9.5 release.
4. Check all three downloads against the final local hashes, remove the pending notice in the release notes and test the website. The site lists packages only when all three installers and signature sidecars are present. This presence check does not verify signatures. The desktop updater verifies them. GitHub's latest-release endpoint excludes prereleases. Only mark a release as latest after deciding to distribute it to the regular update channel.
