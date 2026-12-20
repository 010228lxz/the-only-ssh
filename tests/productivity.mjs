import assert from "node:assert/strict";

export async function productivity(page, shot) {
  const press = key => page.keyboard.press(key);
  const title = name => page.getByTitle(name, { exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const cmd = async (query, expected = query) => {
    await press("Meta+k");
    const input = page.getByLabel("Search commands");
    await input.fill(query);
    await page.getByRole("option").filter({ hasText: expected }).first().click();
  };
  const fail = (...errors) => page.evaluate(errors => window.failures.push(...errors), errors);
  const writes = () => page.evaluate(() => window.calls.filter(c => c.cmd === "term_write"));
  const layout = () => page.locator(".terminal-pane:visible").evaluateAll(panes => panes.map(p =>
    [p.style.left, p.style.top, p.style.width, p.style.height, p.classList.contains("focused")]));
  const unreachable = { kind: "connect_failed", message: "Could not connect to 192.0.2.24:22: No route to host (os error 65)",
    details: { stage: "tcp", os_code: 65 } };
  await cmd("New Connection");
  await page.locator(".cfg-toggle").click();
  await page.locator(".cfg-item").filter({ hasText: "Web server" }).click();
  await fail(unreachable);
  await button("Save and Connect").click();
  await page.getByText(/Check the route or VPN/).waitFor();
  assert.match(await page.getByRole("alert").innerText(), /os error 65/);
  if (shot) {
    await page.mouse.move(0, 0);
    await shot("connection");
  }
  await button("Cancel").click();
  if (shot) {
    await title("Settings").click();
    await button("Dark").click();
    await button("Done").click();
  }
  await page.locator(".term-host:visible").click();
  await press("Meta+f");
  const find = page.getByPlaceholder("Find in terminal");
  await find.fill("atlas");
  await page.locator(".term-find [role=status]").filter({ hasText: /of [2-9]/ }).waitFor();
  await press("Enter");
  await press("Shift+Enter");
  await title("Regular expression (case sensitive)").click();
  await find.fill("[");
  await page.getByText("Invalid regex").waitFor();
  await find.fill("localhost:[0-9]+");
  await page.getByText("1 of 1").waitFor();
  await press("Escape");
  await page.locator(".term-find").waitFor({ state: "hidden" });
  assert.deepEqual(await writes(), []);

  await cmd("app.py");
  await page.locator("tr.selected").getByText("app.py").waitFor();
  await cmd("logs");
  await page.locator(".crumb.current").getByText("logs").waitFor();
  await title("Back").click();
  await page.locator(".files-table").getByText("README.md").waitFor();
  await title("Forward").click();
  await page.locator(".crumb.current").getByText("logs").waitFor();

  await cmd("New Snippet");
  await page.locator(".editor").getByLabel("Name").fill("Read service logs");
  await page.locator(".editor").getByLabel("Folder").fill("Services");
  await page.locator(".editor textarea").fill("journalctl -u {{service}} -n {{count}}");
  await button("Save Snippet").click();
  await page.locator(".library").getByText("Read service logs").click();
  await page.locator(".editor").getByLabel("service").fill("atlas");
  await page.locator(".editor").getByLabel("count").fill("50");
  assert.equal(await page.locator(".editor pre").innerText(), "journalctl -u atlas -n 50");
  assert.deepEqual(await writes(), []);
  await button("Insert into Terminal").click();
  assert.deepEqual(await writes(), [{ cmd: "term_write", sessionId: "demo", data: "journalctl -u atlas -n 50" }]);
  await page.locator(".side-nav").getByText("Monitor").click();
  await page.locator(".sp-conn-ip").waitFor();
  await title("Toggle sidebar").click();
  assert.equal(await page.locator(".side-drawer[inert]").count(), 1);
  await title("Toggle sidebar").click();

  // A late answer must not open another pane or replace a later prompt.
  await page.evaluate(() => { window.delayConnection = true; });
  await press("Meta+d");
  await button("Stop Waiting").click();
  const late = await page.evaluate(() => window.resumeConnection());
  await page.waitForFunction(id => window.calls.some(c => c.cmd === "disconnect" && c.sessionId === id), late);
  assert.equal((await layout()).length, 1);
  await cmd("Split Right · Build server");
  await page.locator(".pane-divider.right").waitFor();
  assert.equal((await layout()).length, 2);
  const divider = await page.locator(".pane-divider.right").boundingBox();
  await page.mouse.move(divider.x + 3, divider.y + 65);
  await page.mouse.down();
  await page.mouse.move(divider.x + 87, divider.y + 65, { steps: 5 });
  await page.mouse.up();
  assert.notEqual((await layout())[0][2], "50%");
  await page.locator(".terminal-pane").first().click();
  await page.locator(".crumb.current").getByText("logs").waitFor();
  await page.locator(".terminal-pane").nth(1).click();
  await page.locator(".crumb.current").getByText("atlas").waitFor();
  if (shot) {
    await press("Meta+k");
    await page.locator(".palette").waitFor();
    await page.mouse.move(0, 0);
    await shot("commands");
    await press("Escape");
  }
  const sid = await page.evaluate(() => {
    const term = window.calls.filter(c => c.cmd === "monitor_start").at(-1);
    window.emit("term:closed", { session_id: term.sessionId, reason: "connection_lost" });
    return term.sessionId;
  });
  const before = await layout();
  await page.getByText("Connection lost", { exact: true }).waitFor();
  await fail(unreachable);
  await button("Reconnect").click();
  await button("Retry").click();
  await page.locator(".term-banner").waitFor({ state: "hidden" });
  assert.deepEqual(await layout(), before);
  assert(await page.evaluate(sid => window.calls.some(c => c.cmd === "disconnect" && c.sessionId === sid), sid));
  await page.locator(".terminal-pane").first().locator(".xterm-rows").getByText("localhost:8000", { exact: false }).first().waitFor();
  await press("Meta+Shift+d");
  await page.locator(".pane-divider.down").waitFor();
  const savedLayout = await layout();
  assert.equal(savedLayout.length, 3);
  await cmd("New Terminal");
  await page.locator(".tb-tab").nth(1).waitFor();
  await title("Open full monitor view").click();
  await page.locator(".mon-select").selectOption({ index: 0 });
  await page.locator(".mon-host").getByText("Web server").waitFor();
  await page.getByText("Back to terminal", { exact: false }).click();
  await page.locator(".tb-tab").first().click();
  await page.locator(".terminal-pane").first().click();
  await cmd("Save Workspace");
  await page.locator(".editor").getByLabel("Name").fill("Operations");
  await button("Save Workspace").click();
  const workspace = await page.evaluate(() => JSON.parse(localStorage.getItem("linuxssh.workspaces"))[0]);
  assert.equal(workspace.panes.length, 4);
  assert.equal(workspace.panes[0].path, "/srv/atlas/logs");
  assert.equal(workspace.panes[0].cwd, "/srv/atlas");
  assert(!JSON.stringify(workspace).includes("password"));
  assert.deepEqual(await page.evaluate(() => window.violations), []);
  await page.reload();
  const resume = page.locator(".welcome-host").filter({ hasText: "Operations" });
  await resume.waitFor();
  const trust = { kind: "host_key_unknown", message: "Verify server",
    details: { fingerprint: "SHA256:example", key_type: "ssh-ed25519" } };
  await fail(trust);
  await resume.click();
  await page.locator(".hostkey-modal").getByText("Cancel").click();
  assert.equal(await page.locator(".tb-tab").count(), 0);
  await fail(trust, { kind: "password_required", message: "Password required" },
    { kind: "auth_failed", message: "Incorrect passphrase", details: { stage: "auth" } });
  await resume.click();
  await button("Trust and connect").click();
  await page.locator(".connection-sheet input[type=password]").fill("mock");
  await button("Connect").click();
  await page.getByText("Incorrect passphrase").waitFor();
  await page.locator(".connection-sheet input[type=password]").fill("mock-again");
  await button("Connect").click();
  await page.locator(".tb-tab").nth(1).waitFor();
  await page.locator(".pane-divider.down").waitFor();
  assert.deepEqual(await layout(), savedLayout.map((v, i) => [...v.slice(0, 4), i === 0]));
  await page.locator(".crumb.current").getByText("logs").waitFor();
  assert.deepEqual(await writes(), []);
  await button("Insert cd").first().click();
  assert.equal((await writes())[0].data, "cd -- '/srv/atlas'");
  await title("Move pane to new tab").first().click();
  assert.equal(await page.locator(".tb-tab").count(), 3);
  await page.locator(".tb-tab.active .tb-tab-close").click();
  await page.locator(".tb-tab").nth(2).waitFor({ state: "detached" });
  await page.locator(".tb-tab").first().click();
  await title("Close pane").first().click();
  await page.locator(".pane-divider").waitFor({ state: "hidden" });
  await fail(unreachable);
  await cmd("Analytics");
  await page.getByText("Host unreachable").waitFor();
  await button("Retry").click();
  await page.locator(".tb-tab.active").getByText("Analytics").waitFor();
  await page.setViewportSize({ width: 960, height: 620 });
  await press("Meta+k");
  await press("ArrowDown");
  await press("ArrowUp");
  await press("Enter");
  await find.waitFor();
  await press("Escape");
  await cmd("New Connection");
  await button("Save and Connect").waitFor();
  assert(await page.locator(".connection-sheet").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  await press("Escape");
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
  });
  await page.reload();
  await title("Maximize").waitFor();
  await page.locator(".welcome-host").first().click();
  await page.locator(".term-host:visible").click();
  await press("Control+k");
  await press("Control+f");
  await press("Control+c");
  assert.deepEqual((await writes()).map(c => c.data), ["\x0b", "\x06", "\x03"]);
  await press("Control+Shift+k");
  await page.getByLabel("Search commands").waitFor();
  await press("Escape");
  await press("Control+Shift+f");
  await find.waitFor();
  await press("Escape");
  assert.equal((await writes()).length, 3);
}
