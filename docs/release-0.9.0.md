# The Only SSH 0.9.0 · Release candidate

Welcome now puts Quick Connect, saved profiles, favorites and SSH config import together. Star frequently used servers in Hosts or on Welcome. Use the Favorites filter to see every starred host.

**Connect once** opens a temporary profile after review. Choose **Save as a host** to retain it. Temporary profiles do not enter Recent or workspace recovery. Confirmed SSH host fingerprints remain on the device.

**Interactive** handles server-driven login prompts. For servers that ask for a second factor after a key, agent or password, enable **Continue with keyboard-interactive MFA**. The server controls authentication requirements. Saving one of these profiles disables remembered credentials. Interactive sign-in requires a manual connection.

See the [connection guide](../README.md#connect-to-a-server) for accepted address formats, import behavior and MFA limitations. Upgrading directly from shared LinuxSSH storage also follows the [0.8.2 migration procedure](release-0.8.2.md).

## Verification for maintainers

Run the frontend production build and browser suite, then run the locked Rust suite. The additional authentication fixture requires a disposable Python environment with Paramiko 5.1.0. Set THE_ONLY_SSH_TEST_PYTHON to its Python executable and run `cargo test --locked interactive_loopback -- --ignored` from src-tauri. The fixture listens on loopback only, generates temporary keys, and checks successful sign-in, incorrect codes, cancellation, multiple prompts, multiple rounds, password and public-key continuation, and an isolated multi-key SSH agent on Unix.

Before distribution, check the native WebView prompt and keyboard focus on both operating systems, a jump host with MFA, a multi-key agent and your actual MFA provider. Follow the [signing guide](signing.md) for final packages.
