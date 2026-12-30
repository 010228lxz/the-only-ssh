import assert from "node:assert/strict";

export async function tunnelProfiles(page, preview) {
  const key = "linuxssh.tunnelProfiles.v1";
  const saved = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const starts = () => page.evaluate(() => window.calls.filter(c => c.cmd === "tunnel" && c.action.kind === "start"));
  const radio = name => page.getByRole("radio", { name, exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const forwarding = page.getByRole("combobox", { name: "Forwarding" });
  const chooseMode = async label => {
    await forwarding.click();
    await page.getByRole("option", { name: label, exact: true }).click();
    assert.equal(await forwarding.innerText(), label);
  };
  const title = name => page.getByTitle(name, { exact: true });
  const profile = name => page.locator(".tunnel-profiles > .op-line").filter({ hasText: name });
  const name = page.getByLabel("Profile name", { exact:true });
  const auto = page.getByRole("checkbox", { name:"Start on connect" });
  const open = () => radio("Server Tools").click();
  const close = () => title("Close server tools").click();
  const connect = () => page.locator(".welcome-host").filter({ hasText:"Web server" }).click();
  const reconnect = async () => {
    await close();
    const sid = await page.locator(".terminal-pane.focused:visible").getAttribute("data-pane-id");
    await page.evaluate(session_id => window.emit("term:closed", {session_id,reason:"connection_lost"}), sid);
    await button("Reconnect").click();
    await open();
  };
  await page.evaluate(k => {
    localStorage.setItem("linuxssh.sidebar","1");
    localStorage.removeItem(k);
  }, key);
  await page.reload();
  await connect();
  await open();
  assert.equal(await auto.isChecked(), false);
  await name.fill("Web preview");
  await button("Save profile").click();
  await profile("Web preview").getByText("Manual").waitFor();
  await reconnect();
  assert.equal((await starts()).length, 0);
  await title("Edit Web preview").click();
  await auto.check();
  await button("Update profile").click();
  await name.fill("Duplicate");
  await button("Save profile").click();
  await page.getByText("This tunnel is already saved.").waitFor();
  assert.equal((await saved()).length, 1);
  assert.doesNotMatch(JSON.stringify(await saved()), /passphrase|password|id_ed25519|key_path/);
  await forwarding.press("Enter");
  const dynamic = page.getByRole("option", { name: "Dynamic · SOCKS5" });
  await dynamic.waitFor();
  assert(await dynamic.evaluate(el => el.firstElementChild.scrollWidth <= el.firstElementChild.clientWidth),
    "The forwarding menu must show the full SOCKS5 label");
  await page.keyboard.press("Escape");
  await dynamic.waitFor({ state: "hidden" });
  assert(await forwarding.evaluate(el => el === document.activeElement));
  await chooseMode("Dynamic · SOCKS5");
  assert.equal((await starts()).length, 0, "Choosing a mode must not start a tunnel");
  assert.equal(await page.getByText("This tunnel is already saved.").count(), 0);
  await name.fill("Browser proxy");
  await page.getByLabel("Local port").fill("1080");
  await button("Save profile").click();
  assert.equal((await saved()).length, 2);

  // Reload to prove persistence and simulate a port already bound by another app.
  await page.reload();
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (cmd, args, opts) => {
      if (cmd === "tunnel" && args.action.kind === "start") {
        ipc.invoke = invoke;
        throw new Error("Address already in use");
      }
      return invoke(cmd,args,opts);
    };
  });
  await connect();
  await open();
  await profile("Web preview").getByText("Address already in use").waitFor();
  await button("Retry").click();
  await profile("Web preview").getByText("Active").waitFor();
  if (preview) await preview("tunnel-profiles");
  await button("Start Tunnel").click();
  await page.getByText("This tunnel is already running.").waitFor();
  assert.equal((await starts()).length, 1);

  // Keep restoration in flight while a second terminal connects to this host.
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (cmd, args, opts) => {
      const result = invoke(cmd, args, opts);
      if (cmd === "tunnel" && args.action.kind === "start") {
        ipc.invoke = invoke;
        await new Promise(resolve => { window.finishStart = resolve; });
      }
      return result;
    };
  });
  await reconnect();
  await profile("Web preview").getByText("Starting…").waitFor();
  assert.equal((await starts()).length, 2);
  assert.notEqual((await starts())[0].sessionId, (await starts())[1].sessionId);

  // A second transport to the same host must not compete for a live listener.
  await close();
  await title("New terminal").click();
  await page.locator(".tb-menu-add").filter({ hasText: "New terminal on this host" }).click();
  await open();
  await profile("Web preview").getByText("Starting…").waitFor();
  await page.evaluate(() => window.finishStart());
  await profile("Web preview").getByText("Active in another terminal").waitFor();
  assert.equal((await starts()).length, 2);
  await chooseMode("Dynamic · SOCKS5");
  await button("Start Tunnel").click();
  await page.getByText("Port 8080 is already in use.").waitFor();
  await profile("Browser proxy").getByRole("button", {name:"Start"}).click();
  await page.locator(".tunnel-active").getByText(/SOCKS5/).waitFor();
  assert.deepEqual((await starts()).at(-1).action, {
    kind:"start", mode:"dynamic", host:"127.0.0.1", port:1080, target_port:0,
  });
  await button("Stop").click();
  await page.getByText("No active tunnels on this terminal").waitFor();
  await title("Delete Browser proxy").click();
  await profile("Browser proxy").getByRole("button", {name:"Delete", exact:true}).click();
  assert.equal((await saved()).length, 1);

  // Save a profile via a jump host, close the connection, then retarget
  // just the gateway. A matching final host ID is insufficient to restore.
  await close();
  await radio("Hosts").click();
  await title("Edit Build server").click();
  await page.locator(".route-options summary").click();
  await page.getByRole("combobox", { name: "Add jump host" }).click();
  await page.getByRole("option", { name: /^Analytics/ }).click();
  await button("Save and Connect").click();
  await open();
  assert.equal(await profile("Web preview").count(), 0);
  await chooseMode("Remote");
  await name.fill("Remote preview");
  await auto.check();
  await button("Save profile").click();
  await reconnect();
  await profile("Remote preview").getByText("Active").waitFor();
  assert.deepEqual((await starts()).at(-1).action, {
    kind:"start", mode:"remote", host:"127.0.0.1", port:8080, target_port:80,
  });
  await close();
  await page.locator(".tb-tab.active .tb-tab-close").click();
  await page.locator(".tb-tab").filter({ hasText:"Build server" }).waitFor({state:"detached"});
  await radio("Hosts").click();
  await title("Edit Analytics").click();
  await page.getByPlaceholder("IP or domain name").fill("192.0.2.81");
  await button("Save and Connect").click();
  await page.locator(".tb-tab.active").filter({hasText:"Analytics"}).waitFor();
  await radio("Hosts").click();
  await page.locator(".host-tile").filter({hasText:"Build server"}).locator("button").first().click();
  await open();
  await profile("Remote preview").getByText(/Host or jump route changed/).waitFor();
  assert.equal((await starts()).length, 4);
  assert.equal(await profile("Remote preview").getByRole("button", {name:"Start"}).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.violations), []);
  await close();
  await page.evaluate(k => localStorage.removeItem(k), key);
}
