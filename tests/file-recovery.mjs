import assert from "node:assert/strict";

export async function fileRecovery(page, preview) {
  const title = name => page.getByTitle(name, { exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const row = name => page.locator(".files-table:visible").getByText(name, { exact: true });
  const editor = page.getByLabel("Edit remote file", { exact: true });
  const drafts = () => page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith("linuxssh.localDraft.")).map(key => JSON.parse(localStorage.getItem(key))));
  const connect = async (host = "Web server") => {
    await page.reload();
    await page.locator(".welcome-host").filter({ hasText: host }).click();
    await title("Toggle SFTP").click();
    await row("app.py").waitFor();
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.remote = { content: "before\nsame\nbase\n", revision: "initial" };
      window.saves = [];
      window.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
        if (cmd !== "file_action") return invoke(cmd, args, options);
        const a = args.action;
        if (a.kind === "move") return new Promise(resolve => { window.finishMove = resolve; });
        if (!window.remote) throw new Error("File no longer exists");
        if (a.kind === "read") return { ...window.remote };
        if (a.kind === "save") {
          window.saves.push(a);
          if (a.revision !== window.remote.revision) throw new Error("The remote file changed.");
          window.remote = { content: a.content, revision: "saved" };
          return { revision: "saved" };
        }
        return invoke(cmd, args, options);
      };
    });
  };
  const reopen = async () => {
    await button("Local drafts").click();
    await page.getByRole("menuitem", { name: "Recover /srv/atlas/app.py", exact: true }).click();
  };
  const protect = async () => {
    await button("Keep local draft").click();
    await page.getByText(/saved in plain text/).waitFor();
    await button("Enable recovery").click();
    await button("Keep & Close").waitFor();
  };
  const comparison = page.getByRole("region", { name: "Compare remote file and draft" });
  await connect();
  await row("app.py").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit File", exact: true }).click();
  await editor.waitFor();
  await row("README.md").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page.getByLabel("Rename", { exact: true }).fill("README2.md");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !!window.finishMove);
  await editor.fill("local edit");
  await page.evaluate(() => window.finishMove());
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "sftp_list").length >= 2);
  assert.equal(await editor.inputValue(), "local edit");
  assert.deepEqual(await drafts(), []);

  // Consent is per editor. Later keystrokes must survive a restart.
  await protect();
  await editor.fill("mine\nsame\nlocal\n");
  await title("Settings").click();
  await page.getByRole("radio", { name: "Data", exact: true }).click();
  assert.equal(await button("Delete draft /srv/atlas/app.py").isDisabled(), true);
  await button("Done").click();
  await page.evaluate(() => window.emit("term:closed", { session_id: "demo", reason: "connection_lost" }));
  await button("Keep & Close").click();
  assert.equal((await drafts())[0].text, "mine\nsame\nlocal\n");
  await connect("Build server");
  assert.equal(await button("Local drafts").count(), 0);
  await connect();
  await reopen();
  assert.equal(await editor.inputValue(), "mine\nsame\nlocal\n");
  await page.evaluate(() => { window.remote = { content: "theirs\nsame\nbase\n", revision: "remote-2" }; });
  await button("Save").click();
  await comparison.waitFor();
  assert.equal(await title("Use server change").count(), 2);
  if (preview) await preview("comparison");
  await title("Use server change").first().click();
  await button("Reset merge").click();
  assert.equal(await title("Use server change").count(), 2);
  await title("Use server change").first().click();
  await button("Keep & Close").click();
  await reopen();
  await comparison.waitFor();
  await button("Edit merged draft").click();
  assert.equal(await editor.inputValue(), "theirs\nsame\nlocal\n");
  assert.equal(await page.evaluate(() => window.saves.length), 1);
  await button("Save").click();
  await button("Local drafts").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.saves.at(-1).revision), "remote-2");
  assert.equal(await page.evaluate(() => window.remote.content), "theirs\nsame\nlocal\n");
  assert.deepEqual(await drafts(), []);

  // If the remote file disappears, retain a copyable local draft without uploading.
  await editor.fill("copy this");
  await protect();
  await button("Keep & Close").click();
  await page.evaluate(() => { window.remote = null; });
  await reopen();
  assert.equal(await page.getByLabel("Local draft", { exact: true }).inputValue(), "copy this");
  assert.equal(await page.evaluate(() => window.saves.length), 2);
  await button("Keep & Close").click();
  await button("Local drafts").click();
  await page.getByRole("menuitem", { name: "Delete draft /srv/atlas/app.py", exact: true }).click();
  await button("Cancel").click();

  // Reading and deleting a draft remain possible without the original profile.
  await page.reload();
  await title("Settings").click();
  await page.getByRole("radio", { name: "Data", exact: true }).click();
  await page.locator(".profile-maintenance summary").click();
  const host = page.locator(".set-host-row").filter({ hasText: "Web server" });
  await host.getByTitle("Delete connection").click();
  await host.getByRole("button", { name: "Delete", exact: true }).click();
  await host.waitFor({ state: "detached" });
  await button("View draft /srv/atlas/app.py").click();
  assert.equal(await page.getByLabel("Saved draft text").inputValue(), "copy this");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText: async text => { window.copied = text; } },
    });
  });
  await button("Copy draft").click();
  assert.equal(await page.evaluate(() => window.copied), "copy this");
  await button("Delete draft /srv/atlas/app.py").click();
  await button("Cancel").click();
  assert.equal((await drafts()).length, 1);
  await button("Delete draft /srv/atlas/app.py").click();
  await button("Delete draft").click();
  assert.deepEqual(await drafts(), []);
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "connect_host" || c.cmd === "file_action")), false);
  await button("Done").click();
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
