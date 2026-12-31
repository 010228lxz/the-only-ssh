# The Only SSH 0.9.1 · Release candidate

## Compact windows

Choose **Focus terminal** to hide the sidebar and docked files together. **Restore layout** preserves panel sizes. Connection options stay readable at the minimum window size of 960 × 620. The status bar keeps the active endpoint alongside transfers.

## Recover a transfer

Open **Transfers** and expand **Review and retry**. Check the server, local path and remote path. Retry starts a new transfer using the source as it exists now. If a destination exists, choose how to handle it again. For a partially copied folder, **Keep existing** skips matching files.

- The original session takes priority. After a disconnect, reconnect the same saved profile with the same user, server, port and jump route. Keep just one matching session open. Temporary connections require the original session.
- Transfer history is held in memory. Clearing completed entries or quitting removes retry information.
- Cancellation, resume, archive operations, comparisons and multi-step copies or moves have separate workflows. Restart them from their original tools.

## Production profiles

Enable **Production** in the connection editor. Existing profiles default to off. The setting follows the profile across renames. Hostnames and group names do not turn it on automatically.

Review the marked targets before sending a command or enabling live input. High-risk Dashboard commands require a separate acknowledgement. Leaving the window stops live broadcast. Re-enabling live input for production requires a fresh selection. Input already sent cannot be recalled.

These prompts cover Dashboard commands and Broadcast. They do not restrict individual terminals, SFTP or server-side permissions.

## Before public distribution

Verify focus changes, shortcuts and interrupted file and folder transfers with real servers on macOS and Windows. Follow the [signing checklist](signing.md) and verify the updater configuration for distribution builds.
