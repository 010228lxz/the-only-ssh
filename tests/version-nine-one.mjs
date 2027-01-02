import assert from "node:assert/strict";

export async function versionNineOne(page, preview) {
  const original = page.viewportSize();
  const title = name => page.getByTitle(name, { exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const radio = name => page.getByRole("radio", { name, exact: true });
  const emit = (name, data) => page.evaluate(([n, d]) => window.emit(n, d), [name, data]);
  await page.setViewportSize({ width: 960, height: 620 });
  await page.evaluate(() => localStorage.clear());
  await page.goto("http://localhost/?compact");
  await title("Edit Web server").click();
  await page.locator(".route-options summary").click();
  await page.getByRole("switch", { name: /Production/ }).click();
  await button("Save and Connect").click();
  await page.locator(".tb-tab .prod-badge").waitFor();
  await title("Toggle SFTP").click();
  const dock = page.locator(".app.has-side .split-view.docked");
  await dock.waitFor();
  const height = await dock.locator(".files-region").evaluate(el => el.clientHeight);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const checkResize = async () => {
    const resizing = await page.locator(".side-drawer, .term-region, .divider").evaluateAll(nodes =>
      nodes.some(node => node.getAnimations().some(animation =>
        ["width", "height"].includes(animation.transitionProperty) && animation.playState === "running")));
    assert.equal(resizing, false, "Focus mode should fit the terminal directly to its final size");
  };
  await title("Focus terminal").click();
  await page.locator(".app:not(.has-side) .split-view.shell-only").waitFor();
  await checkResize();
  if (preview) await preview("terminal-focus");
  await title("Restore layout").click();
  await dock.waitFor();
  await checkResize();
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await dock.locator(".files-region").evaluate(el => el.clientHeight), height);

  await page.locator(".files-table").getByText("app.py").dblclick();
  const downloads = () => page.evaluate(() => window.calls.filter(c => c.cmd === "sftp_download"));
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "sftp_download"));
  await emit("transfer:progress", {
    task_id: "sftp_download", kind: "download", name: "app.py", done: true,
    transferred: 2, total: 10, error: "Connection lost", error_kind: "connection_lost",
  });
  await page.locator(".sb-transfer.error").waitFor();
  await page.locator(".status-address").waitFor();
  await title("Transfers").click();
  await page.locator(".tx-details summary").click();
  await page.locator(".tx-details").getByText("/srv/atlas/app.py", { exact: true }).waitFor();
  assert(await page.locator(".status-address span").evaluate(el => el.scrollWidth <= el.clientWidth));
  if (preview) await preview("transfer-recovery");
  await button("Copy local path").click();
  assert.equal(await page.evaluate(() => window.clipboardText), "/local/app.py");
  await emit("term:closed", { session_id: "demo", reason: "connection_lost" });
  await page.getByText(/Reconnect to the original host/).waitFor();
  assert.equal(await button("Retry download").count(), 0);
  await page.keyboard.press("Escape");
  await button("Reconnect").click();
  await page.locator(".status-address").waitFor();
  await title("Transfers").click();
  await page.locator(".tx-details summary").click();
  await button("Retry download").click();
  const calls = await downloads();
  assert.deepEqual(calls[1], { ...calls[0], sessionId: "demo2", policy: "fail" });

  // A failed upload can report its outcome before the task ID is returned.
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    let sequence = 0;
    ipc.invoke = async (cmd, args, options) => {
      if (cmd !== "sftp_upload") return invoke(cmd, args, options);
      window.calls.push({ cmd, ...args });
      const task_id = "upload-" + ++sequence;
      const { sessionId: session_id, local, remote } = args;
      await window.emit("transfer:progress", {
        task_id, name: "exists.txt", kind: "upload", done: true, transferred: 0, total: 1,
        ...(sequence === 1 ? { error: "Network error", error_kind: "session_closed" } : {
          error: "File exists", error_kind: "already_exists", retry: { session_id, local, remote, conflict: remote },
        }),
      });
      return task_id;
    };
  });
  const position = await page.locator(".files-scroll:visible").evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { x: (rect.left + 20) * devicePixelRatio, y: (rect.top + 40) * devicePixelRatio };
  });
  await emit("tauri://drag-drop", { position, paths: ["/local/exists.txt"] });
  await button("Overwrite").click();
  await page.locator(".sb-transfer.error").waitFor();
  await title("Transfers").click();
  await page.locator(".tx-details summary").click();
  await button("Retry upload").click();
  await button("Retry and overwrite").waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.cmd === "sftp_upload").map(c => c.policy)),
    ["overwrite", "fail"]);

  await title("New terminal").click();
  await page.locator(".tb-menu").getByText("Build server", { exact: true }).click();
  await page.locator(".tb-tab").nth(1).waitFor();
  await radio("Broadcast").click();
  const dialog = page.locator(".broadcast");
  await dialog.getByRole("textbox").fill("uptime");
  await button("Select all").click();
  await button("Review command").click();
  const confirm = page.getByRole("checkbox", { name: /I confirm/ });
  assert(await button("Send to 2 terminals").isDisabled());
  await confirm.check();
  assert(await button("Send to 2 terminals").isEnabled());
  await dialog.getByText("Back", { exact: true }).click();
  await dialog.getByRole("button", { name: /Live input/ }).click();
  const enable = button("Enable for 2 terminals");
  assert(await enable.isDisabled());
  if (preview) {
    await page.locator('[data-slot="toast-list"] > *').first().waitFor({ state: "hidden" });
    await preview("production-broadcast");
  }
  await confirm.check();
  await enable.click();
  await page.locator(".live-broadcast").waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.locator(".live-broadcast").waitFor({ state: "hidden" });
  await radio("Dashboard").click();
  await button("Run command").click();
  await page.getByLabel("Shell command").fill("sudo uptime");
  await button("Review command").click();
  const run = button("Run on 2 hosts");
  await confirm.check();
  assert(await run.isDisabled());
  await page.locator(".hot input").check();
  assert(await run.isEnabled());
  await page.evaluate(() => localStorage.clear());
  await page.setViewportSize(original);
  await page.goto("http://localhost/");
}
