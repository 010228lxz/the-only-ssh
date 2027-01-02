import assert from "node:assert/strict";
import { checkDestructiveButton } from "./appearance.mjs";

export async function advanced(page) {
  const radio = name => page.getByRole("radio", { name, exact: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const calls = (cmd) => page.evaluate((cmd) => window.calls.filter((c) => c.cmd === cmd), cmd);
  const close = () => page.keyboard.press("Escape");
  const event = (name, data) => page.evaluate(([name, data]) => window.emit(name, data), [name, data]);
  const theme = await page.evaluate(() => {
    const saved = localStorage.getItem("linuxssh.theme");
    localStorage.setItem("linuxssh.theme", "dark");
    return saved;
  });
  await page.reload();
  await page.evaluate(saved => {
    if (saved == null) localStorage.removeItem("linuxssh.theme");
    else localStorage.setItem("linuxssh.theme", saved);
    window.failures.push({
      kind: "host_key_changed", message: "Host key changed",
      details: { fingerprint: "SHA256:new", known_fingerprint: "SHA256:saved" },
    });
  }, theme);
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await checkDestructiveButton(button("Replace saved key and connect"));
  await button("Cancel").click();
  await page.reload();
  await button("Local Terminal").click();
  await page.getByText("Local shell", { exact: true }).waitFor();
  await page.keyboard.press("Control+Shift+j");
  assert.equal(await page.locator(".files-card:visible").count(), 0);
  assert.equal((await calls("sftp_list")).length, 0);
  assert.equal((await calls("monitor_start")).length, 0);
  await page.locator(".tb-tab button").first().click();
  await button("New Connection").click();
  await page.getByPlaceholder("IP or domain name").fill("192.0.2.100");
  await page.getByLabel("Username",{exact:true}).fill("alex");
  await page.getByPlaceholder("e.g. prod-web-01", { exact: false }).fill("Private host");
  await page.getByText("Connection options", { exact: true }).click();
  await page.getByRole("combobox", { name: "Add jump host" }).click();
  await page.getByRole("option", { name: /^Web server/ }).click();
  await page.getByRole("switch", { name: "Reconnect after network loss" }).click();
  await page.getByPlaceholder("Optional session name").fill("dev");
  await page.getByPlaceholder("Enter password").fill("destination");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const supportsSweep = await page.evaluate(() => {
    window.sweeps = 0;
    const root = document.documentElement;
    new MutationObserver(records => {
      if (root.hasAttribute("data-sweep")) window.sweepDirection = root.dataset.sweep;
      window.sweeps += records.filter(record => record.oldValue === null).length;
    }).observe(root, { attributeFilter: ["data-sweep"], attributeOldValue: true });
    return !!document.startViewTransition && !!document.createElement("canvas").getContext("webgl2");
  });
  await page.evaluate(() =>
    window.failures.push(
      {
        kind: "host_key_unknown",
        message: "Trust",
        details: { host: "192.0.2.24", port: 22, hop_id: "0", fingerprint: "SHA256:gateway" },
      },
      { kind: "password_required", message: "Sign in", details: { hop_id: "0" } },
    ),
  );
  await button("Save and Connect").click();
  await button("Trust and connect").click();
  await page.getByPlaceholder("Enter the key passphrase").fill("gateway");
  await page.getByTitle("Show passphrase").click();
  await page.evaluate(() => { window.delayConnection = true; });
  await button("Connect").click();
  await page.waitForFunction(() => !!window.resumeConnection);
  // A host-key decision and a password prompt are both intermediate steps.
  assert.equal(await page.evaluate(() => window.sweeps), 0);
  assert.equal(await page.locator("#connection-secret").getAttribute("type"), "password");
  await page.evaluate(() => window.resumeConnection());
  await page.locator(".shell-only").waitFor();
  if (supportsSweep) {
    await page.waitForFunction(() => window.sweeps === 1);
    assert.equal(await page.evaluate(() => window.sweepDirection), "top");
    await page.locator("html[data-sweep]").waitFor({ state: "detached" });
    await page.locator("[data-sweep-band]").waitFor({ state: "detached" });
  }
  assert.equal(await page.evaluate(() => window.sweeps), supportsSweep ? 1 : 0);
  assert.equal(await page.locator(".connection-sheet, .connecting, [data-sweep-band]").count(), 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByTitle("Monitor", {exact:true}).click();
  await page.getByTitle("Inspect processes").click();
  await page.locator(".proc-table").waitFor();
  await page.getByText("Back to terminal", { exact: false }).click();
  await page.locator(".sp-dir-row").filter({ hasText: "/var" }).click();
  assert.equal((await calls("sftp_list")).at(-1).path, "/var");
  await radio("Server Tools").click();
  const attempts = await calls("connect_host");
  assert.equal(attempts[1].acceptFor, "0");
  assert.equal(attempts[2].password, "destination");
  assert.equal(attempts[2].hopPasswords["0"], "gateway");
  const profile = (await calls("save_host")).at(-1).host;
  assert.deepEqual(profile.jump_ids, ["0"]);
  assert.equal(profile.tmux, "dev");
  const sid = (await calls("monitor_start")).at(-1).sessionId;
  await button("Start Tunnel").click();
  await page.getByText("0 connected").waitFor();
  await button("Stop").click();
  await page.getByText("No active tunnels on this terminal").waitFor();
  await radio("Docker").click();
  await page.getByTitle("View logs for atlas").click();
  await page.getByText("Listening on port 8000").waitFor();
  await page.locator(".ops").getByText("Back", { exact: true }).click();
  await button("Restart").first().click();
  await button("Cancel").click();
  assert.equal((await calls("admin")).filter((c) => c.action.operation === "restart").length, 0);
  await radio("Services").click();
  await page.getByPlaceholder("Filter systemd services").fill("backup");
  await button("Start").click();
  await button("Confirm Start").click();
  await button("Start").waitFor();
  assert.ok(
    (await calls("admin")).some((c) => c.action.operation === "start" && c.action.id === "backup.service"),
  );
  await radio("Alerts").click();
  await page.getByLabel("CPU threshold").fill("85");
  await button("Save Alerts").click();
  await page.evaluate((sid) => {
    for (const cpu of [90, 92]) window.emit("monitor:stats", { session_id: sid, stats: { ...window.stats, cpu } });
  }, sid);
  await page
    .locator(".op-list")
    .getByText(/CPU 90%/)
    .waitFor();
  assert.equal(await page.locator(".op-list > div").count(), 1);
  await close();
  await page.getByTitle("New terminal", { exact: true }).click();
  await page.locator(".tb-menu").getByText("Local Terminal", { exact: false }).click();
  await page.getByText("Local shell", { exact: true }).waitFor();
  await event("term:closed", { session_id: sid, reason: "connection_lost" });
  await page.waitForFunction(() => window.calls.filter((c) => c.cmd === "connect_host").length === 4);
  await page.getByText("Local shell", { exact: true }).waitFor();
  assert.equal((await calls("connect_host")).at(-1).hostId, "3");
  const second = (await calls("monitor_start")).at(-1).sessionId;
  assert.notEqual(sid, second);
  await event("term:closed", { session_id: second, reason: "remote_closed" });
  await page.locator(".tb-tab").first().click();
  await page.getByText("Session ended", { exact: true }).waitFor();
  assert.equal(await page.getByText("Stop retry", { exact: false }).count(), 0);
  await page.getByTitle("Settings", { exact: true }).click();
  await page.getByRole("radio",{name:"Data",exact:true}).click();
  await button("Folder Sync…").click();
  await button("Choose Folder").click();
  await button("Publish to Folder").click();
  await page.getByText(/Published to/).waitFor();
  const shared = await page.evaluate(() => window.shared);
  assert.equal(shared.hosts.length, 3);
  for (const h of shared.hosts)
    assert.deepEqual(Object.keys(h).sort(), ["group", "host", "name", "port", "username"]);
  await page.evaluate(() => {
    window.shared.hosts.push({
      name: "Laptop",
      username: "alice",
      host: "192.0.2.73",
      port: 2222,
      group: "Office",
    });
  });
  await page.getByRole("dialog", { name: "Folder Sync" }).getByRole("button", { name: "Refresh" }).click();
  await page.getByText("Laptop", { exact: true }).waitFor();
  await button("Apply to This Computer").click();
  await page.getByText(/1 host added/).waitFor();
  assert.equal((await calls("save_host")).at(-1).host.save_password, false);
  await button("Disconnect").click();
  assert.equal(await page.evaluate(() => localStorage.getItem("linuxssh.syncFolder")), null);
}
