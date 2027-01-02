import assert from "node:assert/strict";

export async function recoveryWindows(page, preview) {
  const title = name => page.getByTitle(name, {exact:true});
  const button = name => page.getByRole("button", {name, exact:true});
  const calls = cmd => page.evaluate(c => window.calls.filter(x => x.cmd === c), cmd);
  const key = "linuxssh.lastSession.v1";
  const saved = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const restore = page.locator(".resume-layout button").first();
  await page.reload();
  await page.locator(".welcome-host").filter({hasText:"Web server"}).click();
  await title("Split terminal").click();
  await page.getByRole("option").filter({hasText:"Split Right · Build server"}).click();
  await page.locator(".pane-divider.right").waitFor();
  await title("Toggle SFTP").click();
  await page.locator(".files-table:visible").getByText("logs").dblclick();
  await page.locator(".crumb.current").getByText("logs").waitFor();
  await title("New terminal").click();
  await page.locator(".tb-menu").getByText("Local Terminal", {exact:false}).click();
  await page.getByText("Local shell", {exact:true}).waitFor();
  const snapshot = await saved();
  assert.equal(snapshot.panes.length, 3);
  assert.equal(snapshot.panes[1].path, "/srv/atlas/logs");
  assert.equal(snapshot.panes[2].hostId, "@local");
  assert.doesNotMatch(JSON.stringify(snapshot), /password|id_ed25519|BEGIN PRIVATE|localhost:8000/);
  // A host with a matching ID and a changed destination must not restore.
  await page.evaluate(([k, saved]) => {
    saved.endpoints[0][1] = "different destination";
    localStorage.setItem(k, JSON.stringify(saved));
  }, [key, snapshot]);
  await page.reload();
  await page.locator(".resume-layout").getByText(/unavailable or has changed/).waitFor();
  assert(await restore.isDisabled());
  assert.equal((await calls("connect_host")).length, 0);
  await page.evaluate(([k, saved]) => localStorage.setItem(k, JSON.stringify(saved)), [key, snapshot]);
  await page.reload();
  // Interrupt the second pane at its trust prompt. Keep all three saved panes.
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (cmd, args, options) => {
      if (cmd === "connect_host" && args.hostId === "1") window.failures.push({
        kind:"host_key_unknown", message:"Verify server",
        details:{fingerprint:"SHA256:example", key_type:"ssh-ed25519"},
      });
      return invoke(cmd, args, options);
    };
  });
  await restore.click();
  await page.locator(".hostkey-modal").getByText("Cancel").click();
  assert.equal((await saved()).panes.length, 3);
  await page.reload();
  await restore.waitFor();
  assert.equal((await calls("connect_host")).length, 0);
  if (preview) await preview("recovery");
  await restore.click();
  await page.getByText("Local shell", {exact:true}).waitFor();
  assert.equal((await calls("connect_host")).length, 2);
  assert.equal((await calls("open_local")).length, 1);
  assert.equal((await calls("term_write")).length, 0);
  const tabs = page.locator("[data-terminal-tab]");
  await tabs.first().click();
  await page.locator(".pane-divider.right").waitFor();
  assert.equal(await tabs.count(), 2);
  await page.locator(".terminal-pane:visible").last().click();
  await page.locator(".crumb.current").getByText("logs").waitFor();
  await title("Open in SFTP tab").filter({visible:true}).click();
  await tabs.first().click();
  const original = await page.locator(".terminal-pane.focused").getAttribute("data-pane-id");
  const child = await page.context().newPage();
  const errors = [];
  child.on("pageerror", e => errors.push(e.message));
  try {
    await title("Move tab to new window").click();
    await page.waitForFunction(() => window.calls.some(c => c.cmd === "terminal_window" && c.action === "open"));
    const {label} = (await calls("terminal_window")).at(-1);
    await child.goto("http://localhost/?window=" + label);
    await child.locator(".pane-divider.right").waitFor();
    await child.locator(".xterm-rows").getByText("alex@web-01",{exact:false}).first().waitFor();
    assert.equal(await child.locator(".terminal-pane:visible").count(), 2);
    assert.equal(await child.evaluate(() => window.calls.some(c => c.cmd === "connect_host" || c.cmd === "monitor_start")), false);
    await page.evaluate(session_id => window.emit("term:data", {session_id,data:btoa("\r\nOutput while detached\r\n")}), original);
    await child.getByText("Output while detached",{exact:false}).first().waitFor();
    await child.locator(".terminal-pane.focused .term-host").click();
    await child.keyboard.press("x");
    await page.waitForFunction(() => window.calls.some(c=>c.cmd==="term_write"));
    assert.deepEqual(await calls("term_write"), [{cmd:"term_write", sessionId:original, data:"x"}]);
    await child.evaluate(() => { window.clipboardText = "floating"; });
    await child.locator(".terminal-pane.focused .term-host").click({ button: "right" });
    await page.waitForFunction(() => window.calls.some(c => c.cmd === "term_write" && c.data === "floating"));
    assert.deepEqual((await calls("term_write")).at(-1), {cmd:"term_write", sessionId:original, data:"floating"});
    const mod = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control");
    await child.keyboard.press(mod + "+=");
    await page.waitForFunction(() => localStorage.getItem("linuxssh.fontSize") === "17");
    await child.keyboard.press(mod + "+0");
    await page.waitForFunction(() => localStorage.getItem("linuxssh.fontSize") === "16");
    if (preview) await child.screenshot({path:process.env.TESTROOT+"/floating.png",scale:"css"});
    await page.locator(".tb-tab").filter({hasText:"SFTP · Build server"}).click();
    const terminalBounds = await child.locator(".terminal-card").boundingBox();
    await page.keyboard.press(mod === "Meta" ? "Meta+f" : "Control+Shift+f");
    await child.getByPlaceholder("Find in terminal").fill("detached");
    await child.locator(".term-find [role=status]").getByText("1 of 1").waitFor();
    const findBounds = await child.locator("header .term-find").boundingBox();
    assert(findBounds.y + findBounds.height <= terminalBounds.y);
    assert.deepEqual(await child.locator(".terminal-card").boundingBox(), terminalBounds);
    await child.keyboard.press("Escape");
    await title("Path options").filter({visible:true}).click();
    await page.getByRole("menuitem", {name:"Insert cd in Terminal", exact:true}).click();
    await page.waitForFunction(() => window.calls.filter(c=>c.cmd==="term_write").length === 3);
    assert.deepEqual((await calls("term_write")).at(-1),
      {cmd:"term_write", sessionId:original, data:"cd -- '/srv/atlas/logs'"});
    await title("Settings").click();
    await page.getByRole("radio", { name: "Data", exact: true }).click();
    await page.locator(".profile-maintenance summary").click();
    await page.locator(".set-host-row").filter({hasText:"Build server"}).getByTitle("Rename").click();
    await page.locator(".set-rename-input").fill("Build runner");
    await page.locator(".set-rename-input").press("Enter");
    await child.locator("header").getByText("Build runner").waitFor();
    await button("Done").click();
    await child.getByRole("button", {name:"Return to main window"}).click();
    await page.locator(".terminal-pane.focused .xterm-rows").getByText("Output while detached",{exact:false}).waitFor();
    assert.equal((await calls("terminal_window")).at(-1).action, "close");
    assert.equal((await calls("disconnect")).length, 0);
    assert.deepEqual(errors, []);
  } finally { await child.close(); }
  // A dropped tab preserves the underlying sessions even on native close.
  await tabs.first().dragTo(title("Move tab to new window"));
  await page.waitForFunction(() => window.calls.filter(c=>c.cmd==="terminal_window"&&c.action==="open").length===2);
  const next = (await calls("terminal_window")).at(-1);
  await page.evaluate(name=>window.emit("terminal:returned",name),next.label);
  await page.locator(".pane-divider.right").waitFor();
  assert.equal((await calls("disconnect")).length, 0);
  await title("Settings").click();
  await page.getByRole("radio", { name: "Data", exact: true }).click();
  const remember = page.getByRole("switch", { name: "Remember session layout" });
  assert(await remember.isChecked());
  await remember.click();
  assert(!(await remember.isChecked()));
  assert.equal(await saved(),null);
  await remember.press("Space");
  assert(await remember.isChecked());
  assert.equal((await saved()).panes.length,3);
  await button("Done").click();
  await page.reload();
  await title("Forget previous session").click();
  assert.equal(await saved(),null);
}
