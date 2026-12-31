import assert from "node:assert/strict";

export async function sessionSafety(page) {
  const radio = name => page.getByRole("radio", { name, exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const title = name => page.getByTitle(name, { exact: true });
  const calls = cmd => page.evaluate(cmd => window.calls.filter(c => c.cmd === cmd), cmd);
  const address = page.getByPlaceholder("IP or domain name");
  const save = button("Save and Connect");
  const hostError = page.locator(".connection-sheet .form-error");
  await page.reload();
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();

  // A display rename is safe. Retargeting the live shell is not.
  await title("Settings").click();
  await page.getByRole("radio", { name: "Data", exact: true }).click();
  await page.locator(".profile-maintenance summary").click();
  await page.locator(".set-host-row").filter({ hasText: "Web server" }).getByTitle("Rename").click();
  await page.locator(".set-rename-input").fill("Frontend");
  await button("Save").click();
  await page.locator(".tb-tab").getByText("Frontend", { exact: true }).waitFor();
  await button("Done").click();
  await radio("Hosts").click();
  await title("Edit Frontend").click();
  await address.fill("192.0.2.90");
  await save.click();
  await hostError.filter({ hasText: "Close all sessions" }).waitFor();
  await button("Cancel").click();
  assert.equal((await calls("save_host")).length, 1);
  assert.equal((await calls("connect_host")).length, 1);
  await page.locator(".tb-tab").first().click();
  assert.equal(await page.locator(".status-address").textContent(), "alex@192.0.2.24 · 22");

  await radio("Hosts").click();
  // Stop Waiting dismisses the sheet before the connection actually returns.
  await page.evaluate(() => { window.delayConnection = true; });
  await page.locator(".host-tile").filter({ hasText: "Build server" }).locator("button").first().click();
  await page.waitForFunction(() => !!window.resumeConnection);
  await button("Stop Waiting").click();
  await title("Edit Build server").click();
  await address.fill("192.0.2.91");
  await save.click();
  await hostError.filter({ hasText: "pending connection" }).waitFor();
  assert.equal((await calls("save_host")).length, 1);
  const abandoned = await page.evaluate(() => window.resumeConnection());
  await page.waitForFunction(sid => window.calls.some(c => c.cmd === "disconnect" && c.sessionId === sid), abandoned);
  await page.locator(".route-options summary").click();
  await page.getByRole("combobox", { name: "Add jump host" }).click();
  await page.getByRole("option", { name: /^Analytics/ }).click();
  await page.getByRole("switch", { name: "Reconnect after network loss" }).click();
  // A failed profile write must leave the previous address intact, release
  // the mutation guard and avoid dialing until the write actually succeeds.
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (cmd, ...args) => {
      if (cmd !== "save_host") return invoke(cmd, ...args);
      ipc.invoke = invoke;
      throw new Error("Profile write failed");
    };
  });
  await save.click();
  await hostError.filter({ hasText: "Profile write failed" }).waitFor();
  assert.equal(await save.getAttribute("data-state"), "idle");
  assert.equal(await button("Saved").count(), 0);
  assert.equal((await calls("connect_host")).length, 2);
  assert.equal(await page.locator(".host-tile").filter({ hasText: "Build server" }).getByText("alex@192.0.2.36").count(), 1);
  await page.evaluate(() => { window.delayConnection = true; window.resumeConnection = undefined; });
  await save.click();
  await page.waitForFunction(() => !!window.resumeConnection);
  await save.locator("[data-glass-drop] [data-glass-spin]").waitFor();
  assert(await button("Save Changes").isDisabled());
  await page.evaluate(() => window.resumeConnection());
  await page.locator(".tb-tab.active").getByText("Build server", { exact: true }).waitFor();
  assert.equal((await calls("save_host")).at(-1).host.host, "192.0.2.91");

  // A gateway in use is protected even without its own terminal tab.
  await radio("Hosts").click();
  await title("Edit Analytics").click();
  await page.getByLabel("Username", { exact: true }).fill("other");
  await save.click();
  await hostError.filter({ hasText: "Close all sessions" }).waitFor();
  await button("Cancel").click();
  assert.equal((await calls("save_host")).length, 2);

  // Start an edit while a background reconnect is pending. The new transport
  // must be discarded and retry should resume only once the editor unlocks.
  await page.locator(".tb-tab").filter({hasText:"Build server"}).click();
  await title("Toggle SFTP").click();
  await page.locator(".files-table:visible").getByText("app.py").click();
  await page.keyboard.press("Space");
  await button("Edit").click();
  const editor = page.getByLabel("Edit remote file");
  const sid = (await calls("monitor_start")).at(-1).sessionId;
  await page.evaluate(session_id => {
    window.delayConnection = true;
    window.resumeConnection = undefined;
    return window.emit("term:closed", { session_id, reason: "connection_lost" });
  }, sid);
  await page.waitForFunction(() => !!window.resumeConnection);
  await editor.fill("unsaved draft");
  const rejected = await page.evaluate(() => window.resumeConnection());
  await page.waitForFunction(sid => window.calls.some(c => c.cmd === "disconnect" && c.sessionId === sid), rejected);
  assert.equal(await editor.inputValue(), "unsaved draft");
  await title("Close preview").click();
  await button("Discard").click();
  await page.locator(".term-banner").waitFor({ state: "hidden" });
  assert.equal((await calls("connect_host")).length, 5);
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
