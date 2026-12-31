import assert from "node:assert/strict";
export async function versionEight(page, preview) {
  await page.evaluate(() => {
    localStorage.setItem("linuxssh.sidebar", "1");
    localStorage.removeItem("linuxssh.commandHistory.v1");
  });
  await page.reload();
  const title = (name) => page.getByTitle(name, { exact: true }).filter({ visible: true });
  const radio = (name) => page.getByRole("radio", { name, exact: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shot = async (name) => {
    if (preview) await preview(name);
  };
  const sheet = page.getByRole("dialog", { name: "Multi-host command" });
  const tools = page.locator(".ops");
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.jobs = [];
    window.keys = [];
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
      if (cmd === "managed_keys") {
        if (args.action.kind === "create") {
          window.keys = [
            {
              name: args.action.name,
              public: "ssh-ed25519 PUBLIC",
              fingerprint: "SHA256:demo",
              path: "/test/key",
            },
          ];
        }
        return window.keys;
      }
      if (cmd !== "exec_stream") return invoke(cmd, args, options);
      const { action, id, sessionId } = args;
      window.jobs.push({ action, sessionId });
      const fail = action.kind === "run" && sessionId === "demo";
      const stdout =
        action.kind === "git"
          ? {
              root: "/srv/atlas\n",
              status:
                "# branch.head main\0# branch.ab +2 -1\0" +
                "1 .M N... 100644 100644 100644 x y app.py\0? todo.md\0",
              log: "a".repeat(40) + "\t2026-12-24\tUpdate app\n",
              stash: "stash@{0}: WIP\n",
              remotes: "origin\n",
              diff: "-old\n+updated",
              commit: "+committed",
            }[action.op]
          : action.kind === "install_key"
            ? "Installed"
            : fail
              ? ""
              : "server output";
      await window.emit("exec:stream", {
        sessionId,
        id,
        done: true,
        result: { status: fail ? 7 : 0, stderr: fail ? "failed task" : "", stdout, truncated: false },
      });
    };
  });
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await title("Split terminal").click();
  await page.getByRole("option").filter({ hasText: "Split Right · Build server" }).click();
  await page.locator(".pane-divider.right").waitFor();
  await radio("Dashboard").click();
  await page.getByText("2 of 3 connected").waitFor();
  assert.equal(await page.locator(".health-table tbody tr").count(), 3);
  await shot("dashboard");
  await button("Run command").click();
  await page.getByLabel("Shell command").fill("sudo uptime");
  await button("Review command").click();
  assert.equal(await button("Run on 2 hosts").isDisabled(), true);
  assert.equal(await page.evaluate(() => window.jobs.length), 0);
  await sheet.getByRole("checkbox").check();
  await button("Run on 2 hosts").click();
  await sheet.getByText("server output").waitFor();
  await sheet.getByText("failed task").waitFor();
  assert.equal(await sheet.getByText("7", { exact: true }).count(), 1);
  assert.deepEqual(await page.evaluate(() => window.jobs.map((x) => x.sessionId).sort()), ["demo", "demo2"]);
  await shot("results");
  await page.keyboard.press("Escape");
  await radio("Server Tools").click();
  await radio("Git").click();
  await tools.getByText(/main · \/srv\/atlas/).waitFor();
  await button("Working tree").click();
  await tools.getByText("+updated").waitFor();
  await shot("git");
  await tools.getByText("Update app", { exact: false }).click();
  await tools.getByText("+committed").waitFor();
  await radio("SSH Keys").click();
  await page.getByLabel("Key name").fill("work");
  await page.getByLabel("Key passphrase", { exact: true }).fill("temporary-test");
  await button("Generate key").click();
  await button("Copy public key").click();
  assert.equal(await page.evaluate(() => window.clipboardText), "ssh-ed25519 PUBLIC");
  await button("Install on server…").click();
  assert.equal(await page.evaluate(() => window.jobs.filter((x) => x.action.kind === "install_key").length), 0);
  await button("Confirm installation").click();
  await button("Copy public key").waitFor();
  assert.equal(await page.evaluate(() => window.jobs.filter((x) => x.action.kind === "install_key").length), 1);
  await radio("Server Tools").click();
  await radio("History").click();
  const save = tools.getByRole("checkbox");
  assert.equal(await save.isChecked(), false);
  await save.check();
  await page.keyboard.press("Escape");
  const focused = page.locator(".terminal-pane.focused");
  const sid = await focused.getAttribute("data-pane-id");
  const output = async (text) => {
    await page.evaluate(({ sid, text }) => window.emit("term:data", { session_id: sid, data: btoa(text) }), {
      sid,
      text,
    });
  };
  await focused.locator(".term-host").click();
  await output("\r\n$ ls -la");
  await focused.locator(".xterm-rows").getByText("$ ls -la", { exact: false }).waitFor();
  await page.keyboard.press("Enter");
  await output("\r\n$ export TOKEN=private");
  await focused.locator(".xterm-rows").getByText("TOKEN=private", { exact: false }).waitFor();
  await page.keyboard.press("Enter");
  await output("\r\ncustom prompt \x1b]133;B\x07git status");
  await focused.locator(".xterm-rows").getByText("git status", { exact: false }).waitFor();
  await page.keyboard.press("Enter");
  await output("\r\n\x1b]133;D;3\x07");
  const mac = await page.evaluate(() => /Macintosh/.test(navigator.userAgent));
  await page.keyboard.press(mac ? "Meta+Shift+r" : "Control+Shift+r");
  await tools.getByText(/Exit 3/).waitFor();
  assert.equal(await tools.locator("article").count(), 2);
  await tools.getByLabel("Search command history").fill("ls");
  await tools.getByText("ls -la", { exact: true }).waitFor();
  assert.equal(await tools.getByText(/TOKEN=/).count(), 0);
  await button("Insert").click();
  await page.waitForFunction(() => window.calls.filter((c) => c.cmd === "term_write").at(-1)?.data === "ls -la");
  await title("New Connection").click();
  await radio("Agent").click();
  await page.getByLabel("SSH agent socket", { exact: false }).waitFor();
  assert.equal(await page.locator("#connection-secret").count(), 0);
  await shot("agent");
  await page.keyboard.press("Escape");
}
