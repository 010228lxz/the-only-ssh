# The Only SSH 0.9.4 · Release candidate

## Import SSH config

Review the available, saved and blocked counts before importing. Incomplete entries and hosts that depend on an unavailable gateway are excluded from **Select available hosts**. Choose **Use in form** to complete an entry with a resolvable route. Save missing gateways first, then reopen the importer to review the remaining hosts.

The importer checks the selection before saving, then writes profiles in dependency order. If storage fails during import, already saved profiles remain available. Check the results before retrying.

## Compact layouts

At the minimum window size of 960 × 620, the default New Connection form shows **Connection options** below the authentication switches. Expanded options and longer forms scroll. Transfer details have a more opaque background. Drag the sidebar divider from its inner edge or double-click to restore its default width.

## Restore a workspace

If a server rejects the password or key passphrase you entered during restore, retry in the same credential prompt. The app continues opening the remaining panes after a successful sign-in.

## Distribution checks

- Run CI on the release commit. Check migration on Windows with a managed key and verify that the original key is unchanged.
- Exercise the Favorites filter at minimum window size with both the default and widest sidebar. Test a mixed config with a missing username, a dependent host and an independent valid entry.
- Verify the updater key before tagging. Follow the [signing guide](signing.md) and test downloaded packages and upgrades on clean machines.
