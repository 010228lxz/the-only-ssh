import assert from "node:assert/strict";

export async function dualPane(page, preview) {
  await page.evaluate(() => localStorage.setItem("linuxssh.sidebar", "1"));
  await page.reload();
  const title = (name) => page.getByTitle(name, { exact: true }).filter({ visible: true });
  const press = (k) => page.keyboard.press(k);
  const left = page.locator('[data-file-pane="0"]:visible');
  const right = page.locator('[data-file-pane="1"]:visible');
  const row = (side, name) => side.locator("tbody").getByText(name, { exact: true });
  const wait = () => page.locator(".dual-files:visible #transfer-target").filter({ hasText: /Tab switches panes|^To / }).waitFor({ state: "attached" });
  const calls = (cmd) => page.evaluate((cmd) => window.calls.filter((c) => c.cmd === cmd), cmd);
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await title("Split terminal").click();
  await page.getByRole("option").filter({ hasText: "Split Right · Build server" }).click();
  await page.locator(".pane-divider.right").waitFor();
  await title("SFTP view").click();
  await page.getByRole("menuitem", { name: "Open in SFTP Tab" }).click();
  await page.locator(".full-files").waitFor();
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__.invoke;
    const files = ["projects", "app.py", "notes.txt", "release.zip", ".hidden"];
    const entry = (name, i) => ({
      name,
      path: "/local/" + name,
      size: i === 1 ? 744 : 50,
      mtime: 1770000000,
      is_dir: !i,
      is_symlink: false,
    });
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
      const a = args?.action;
      if (cmd === "local_pane" || (cmd === "file_action" && a.kind === "check")) {
        window.calls.push({ cmd, ...args });
        if (a.kind === "list") {
          if (a.path === "/slow")
            return new Promise((resolve) => {
              window.resumeFolder = () => resolve({ path: a.path, entries: [] });
            });
          return {
            path: a.path || "/local",
            entries: a.path && a.path !== "/local" ? [] : files.map(entry),
            parent: "/local",
            skipped: 0,
          };
        }
        if (a.kind === "check")
          return { digest: window.changed && cmd === "local_pane" ? "other" : "match", next: a.size };
        return null;
      }
      if (cmd === "local_path_info")
        return { path: args.dir + "/" + args.name, exists: !!window.exists, is_dir: false };
      if (cmd === "sftp_download" && window.cancelTransfer) {
        window.calls.push({ cmd, ...args });
        const task_id = "cancelled";
        queueMicrotask(() =>
          window.emit("transfer:progress", {
            task_id,
            name: "app.py",
            kind: "download",
            done: true,
            error: "Cancelled",
            error_kind: "cancelled",
            skipped_total: 0,
          }),
        );
        return task_id;
      }
      return ipc(cmd, args, opts);
    };
  });
  await title("Dual pane").click();
  await row(left, "notes.txt").click();
  await row(right, "app.py").waitFor();
  assert.equal(await row(left, ".hidden").count(), 0);
  if (preview) await preview("dual-pane");
  await press("F5");
  await page.waitForFunction(() =>
    window.calls.some(
      (c) => c.cmd === "sftp_upload" && c.local === "/local/notes.txt" && c.remote === "/srv/atlas/notes.txt",
    ),
  );
  await wait();
  await press("Tab");
  await right.locator(".pane-list:focus").waitFor({ state: "attached" });
  await row(right, "app.py").click();
  assert.equal(await left.locator(".selected").count(), 1);
  await page.evaluate(() => (window.exists = true));
  await press("F5");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal((await calls("sftp_download")).length, 0);
  await page.evaluate(() => (window.exists = false));
  await wait();
  await row(right, "app.py").dragTo(left.locator(".pane-list"));
  await page.waitForFunction(() =>
    window.calls.some((c) => c.cmd === "sftp_download" && c.local === "/local/app.py"),
  );
  await wait();
  const move = async () => {
    await row(right, "app.py").click();
    await press("F6");
    await page.locator(".confirm-modal").getByRole("button", { name: "Move", exact: true }).click();
    await wait();
  };
  const removed = async () => (await calls("file_action")).filter((c) => c.action.kind === "remove_moved");
  await page.evaluate(() => (window.cancelTransfer = true));
  await move();
  assert.equal((await removed()).length, 0);
  await page.evaluate(() => {
    window.cancelTransfer = false;
    window.changed = true;
  });
  await move();
  assert.equal((await removed()).length, 0);
  await page.evaluate(() => (window.changed = false));
  await move();
  assert.equal((await removed()).length, 1);
  await row(left, "app.py").click();
  await press("F6");
  await page.locator(".confirm-modal").getByRole("button", { name: "Move", exact: true }).click();
  await wait();
  const localRemoval = (await calls("local_pane")).filter((c) => c.action.kind === "remove_moved");
  assert.deepEqual(localRemoval.map((c) => c.action.path), ["/local/app.py"]);
  const path = left.getByRole("textbox");
  await path.fill("/slow");
  await path.press("Enter");
  await page.waitForFunction(() => !!window.resumeFolder);
  await path.fill("/local");
  await path.press("Enter");
  await row(left, "notes.txt").waitFor();
  await page.evaluate(() => window.resumeFolder());
  assert.equal(await path.inputValue(), "/local");
  const dest = await right.locator('[data-slot="select-trigger"]').innerText();
  const other = dest.includes("Web server") ? "Build server" : "Web server";
  await left.locator('[data-slot="select-trigger"]').click();
  await page.getByRole("option", { name: other, exact: true }).click();
  await row(left, "deploy.sh").click();
  const downloadsBeforeRelay = (await calls("sftp_download")).length;
  await press("F5");
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "sftp_relay"));
  const relay = (await calls("sftp_relay")).at(-1);
  assert.notEqual(relay.sessionId, relay.sourceId);
  assert.equal(relay.file.path, "/srv/atlas/deploy.sh");
  assert.equal(relay.remote, "/srv/atlas/deploy.sh");
  assert.equal((await calls("sftp_download")).length, downloadsBeforeRelay);
  await wait();
  await page.locator(".folder-side .sidebar-brand").getByText(other, { exact: true }).waitFor();
  await page.locator(".folder-side").getByText("srv", { exact: true }).click();
  await row(left, "backups").waitFor();
  assert.equal(await right.getByRole("textbox").inputValue(), "/srv/atlas");
  await left.getByTitle("Follow Shell").click();
  await row(left, "app.py").waitFor();
  assert.equal(await right.getByTitle("Follow Shell").getAttribute("aria-pressed"), "false");
  await page.evaluate(
    (sid) => window.emit("term:data", { session_id: sid, data: btoa("\x1b]7;file://server/srv\x07") }),
    relay.sourceId,
  );
  await row(left, "backups").waitFor();
  assert.equal(await right.getByRole("textbox").inputValue(), "/srv/atlas");
  // Two panes can also browse distinct paths on one SSH session. Moving
  // should use one exclusive rename, without a temporary download.
  await left.locator('[data-slot="select-trigger"]').click();
  await page.getByRole("option", { name: dest.trim(), exact: true }).click();
  await row(left, "app.py").waitFor();
  await left.getByTitle("Parent folder").click();
  await row(left, "backups").waitFor();
  const count = (await calls("sftp_download")).length;
  await move();
  const renames = (await calls("file_action")).filter((c) => c.action.kind === "move");
  assert.equal(renames.at(-1).action.to, "/srv/app.py");
  assert.equal((await calls("sftp_download")).length, count);
  await title("Dock SFTP").click();
  await page.setViewportSize({ width: 960, height: 620 });
  if (preview) await preview("dual-dock");
  await page.setViewportSize({ width: 1440, height: 810 });
  await title("Single pane").click();
  await title("Dual pane").waitFor();
}
