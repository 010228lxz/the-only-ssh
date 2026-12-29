import assert from "node:assert/strict";

export async function broadcastNotifications(page, preview) {
  const title = name => page.getByTitle(name, { exact:true });
  const radio = name => page.getByRole("radio", { name, exact: true });
  const button = name => page.getByRole("button", {name, exact:true});
  const calls = cmd => page.evaluate(cmd => window.calls.filter(c => c.cmd === cmd), cmd);
  const notices = () => calls("plugin:notification|notify");
  const lost = (session_id, reason = "connection_lost") =>
    page.evaluate(payload => window.emit("term:closed", payload), {session_id, reason, message:"private server details"});
  const connect = async () => {
    await page.reload();
    await page.locator(".welcome-host").filter({hasText:"Web server"}).click();
    await page.locator(".shell-only").waitFor();
  };
  const open = async name => {
    await title("New terminal").click();
    await page.locator(".tb-menu").getByText(name, {exact:true}).click();
    await page.locator(".tb-menu").waitFor({ state: "hidden" });
  };
  await page.evaluate(() => localStorage.setItem("linuxssh.sidebar", "1"));
  await connect();
  await title("Split terminal").click();
  await page.getByRole("option").filter({hasText:"Split Right · Build server"}).click();
  await page.locator(".pane-divider.right").waitFor();
  await open("Analytics");
  await title("New terminal").click();
  await page.locator(".tb-menu").getByText("Local Terminal", {exact:false}).click();
  await page.getByText("Local shell", {exact:true}).waitFor();
  await page.locator("[data-terminal-tab]").first().click();
  const dialog = page.getByRole("dialog", {name:"Broadcast command"});
  const command = dialog.getByRole("textbox");
  const checks = dialog.getByRole("checkbox");
  const review = button("Review command");
  const send = button("Send to 2 terminals");
  await radio("Broadcast").click();
  assert.equal(await checks.count(), 3);
  assert.equal(await checks.first().isChecked(), false);
  // Include an off-tab recipient while leaving a visible split pane out.
  await dialog.getByRole("button", { name: /Live input/ }).click();
  const source = await page.locator(".terminal-pane.focused").getAttribute("data-pane-id");
  await dialog.getByRole("checkbox", { name: /Analytics/ }).check();
  await button("Enable for 2 terminals").click();
  await page.locator(".live-broadcast").waitFor();
  const receivers = page.locator(".terminal-pane[data-broadcast]:visible");
  assert.equal(await receivers.count(), 1);
  assert.equal(await receivers.getAttribute("data-pane-id"), source);
  await button("View 2 broadcast terminals").click();
  await dialog.getByText("Analytics", { exact: true }).waitFor();
  assert.equal(await dialog.locator(".broadcast-identity").count(), 2);
  await dialog.getByRole("button", { name: "Stop live broadcast" }).click();
  await page.locator(".live-broadcast").waitFor({ state: "hidden" });
  assert.deepEqual(await calls("term_write"), []);

  await radio("Broadcast").click();
  await button("Select all").click();
  await checks.last().uncheck();
  for (const text of ["echo a\necho b", "echo a\u202eb"]) {
    await command.fill(text);
    assert(await review.isDisabled());
  }
  await command.fill("uptime");
  await review.click();
  await page.keyboard.press("Escape");
  assert.deepEqual(await calls("term_write"), []);
  await radio("Broadcast").click();
  await checks.first().check();
  await checks.nth(1).check();
  await command.fill("uptime");
  await review.click();
  await dialog.getByText("alex@192.0.2.36:22").waitFor();
  assert.equal(await dialog.getByText("Analytics").count(), 0);
  if (preview) await preview("broadcast");
  assert.deepEqual(await calls("term_write"), []);
  await send.click();
  await button("Done").waitFor();
  assert.equal(await dialog.getByText("Queued", {exact:true}).count(), 2);
  assert.deepEqual(await calls("term_write"), ["demo", "demo2"].map(sessionId =>
    ({ cmd:"term_write", sessionId, data:"uptime\r" })));
  await button("Done").click();
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (cmd, args, options) =>
      cmd === "term_write" && args.sessionId === "demo2" ?
        Promise.reject(new Error("Write failed")) : invoke(cmd, args, options);
  });
  await radio("Broadcast").click();
  await command.fill("hostname");
  await checks.first().check();
  await checks.nth(1).check();
  await review.click();
  await send.click();
  await dialog.getByText("Failed", {exact:true}).waitFor();
  await dialog.getByText("Queued", {exact:true}).waitFor();
  await button("Done").click();
  await radio("Broadcast").click();
  await command.fill("whoami");
  await checks.first().check();
  await checks.nth(1).check();
  await review.click();
  await lost("demo2");
  await dialog.getByRole("alert").waitFor();
  assert(await send.isDisabled());
  assert.equal((await calls("term_write")).length, 3);
  assert.deepEqual(await notices(), []);
  assert.deepEqual(await calls("plugin:notification|request_permission"), []);
  await page.keyboard.press("Escape");

  // Desktop alerts are per host, use the existing thresholds, and never
  // include credentials or unfiltered text from the server.
  const limits = page.getByLabel("Resource thresholds", {exact:true});
  const disconnect = page.getByLabel("Unexpected disconnects", {exact:true});
  const sample = async cpu => page.evaluate(cpu =>
    window.emit("monitor:stats", {session_id:"demo",stats:{...window.stats, cpu}}), cpu);
  await connect();
  await radio("Server Tools").click();
  await radio("Alerts").click();
  await page.getByLabel("CPU threshold").fill("85");
  await button("Save Alerts").click();
  await page.evaluate(() => {window.notificationPermission = "denied";});
  await limits.click();
  await page.getByText(/Allow notifications for The Only SSH/).waitFor();
  assert.equal(await limits.isChecked(), false);
  await page.evaluate(() => {window.notificationPermission = "granted";});
  await limits.check();
  await disconnect.check();
  await sample(90);
  await sample(98);
  assert.equal((await notices()).length, 1);
  assert.deepEqual((await notices())[0].options, {title:"Web server",body:"CPU 90% (limit 85%)"});
  if (preview) await preview("desktop-alerts");
  await button("Send test").click();
  assert.equal((await notices()).length, 2);
  await page.evaluate(() => {window.notificationFailure = true;});
  await button("Send test").click();
  await page.getByText("Desktop alerts unavailable").waitFor();
  await connect();
  await radio("Server Tools").click();
  await radio("Alerts").click();
  assert(await disconnect.isChecked());
  await limits.uncheck();
  await page.keyboard.press("Escape");
  await sample(92);
  await open("Build server");
  await lost("demo2");
  assert.deepEqual(await notices(), []);
  await lost("demo");
  await lost("demo");
  assert.equal((await notices()).length, 1);
  assert.deepEqual((await notices())[0].options, {title:"Web server", body:"SSH connection lost."});
  await connect();
  await lost("demo", "user");
  assert.deepEqual(await notices(), []);
  await connect();
  await radio("Server Tools").click();
  await radio("Alerts").click();
  await disconnect.uncheck();
  await page.keyboard.press("Escape");
  await lost("demo");
  assert.deepEqual(await notices(), []);
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
