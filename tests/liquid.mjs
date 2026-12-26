import assert from "node:assert/strict";

export async function liquid(page, shot, capture) {
  const calls = cmd => page.evaluate(cmd => window.calls.filter(c => c.cmd === cmd), cmd);
  const button = name => page.getByRole("button", { name, exact: true });
  const edit = name => button("Edit connection " + name);
  const dialog = page.getByRole("dialog", { name: "Edit Connection" });
  const input = label => dialog.getByLabel(label, { exact: true });
  const search = page.getByRole("combobox", { name: "Search commands" });
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const results = palette.getByRole("option");
  const key = combo => page.keyboard.press(combo);
  const inWindow = el => el.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.bottom <= innerHeight && rect.top >= 0 && rect.right <= innerWidth && rect.left >= 0;
  });

  await edit("Web server").waitFor();
  if (shot) await shot("welcome");
  await edit("Web server").click();
  assert.equal(await input("Name").inputValue(), "Web server");
  assert.equal(await input("Host").inputValue(), "192.0.2.24");
  assert.equal((await calls("connect_host")).length, 0);
  if (shot) await shot("edit-light");
  await input("Port").fill("0");
  await button("Save Changes").click();
  await dialog.getByRole("alert").filter({hasText:"65535"}).waitFor();
  await input("Port").fill("2222");
  await input("Passphrase").fill("sample");
  assert(await button("Save Changes").isDisabled());
  await button("Password").click();
  assert.equal(await input("Password").inputValue(), "");
  await button("Private Key").click();
  await input("Name").fill("Staging");
  await input("Name").press("Enter");
  await edit("Staging").waitFor();
  const saves = await calls("save_host");
  assert.equal(saves.length, 1);
  assert.equal(saves[0].host.id, "0");
  assert.equal(saves[0].host.port, 2222);
  assert.equal((await calls("connect_host")).length, 0);
  assert(!JSON.stringify(saves).includes("sample"));

  await page.locator(".welcome-host").filter({hasText:"Staging"}).click();
  await page.locator(".recent-hosts").waitFor();
  await page.emulateMedia({colorScheme:"dark"});
  await edit("Staging").click();
  if (shot || capture) {
    await page.locator(".toast").waitFor({state:"hidden"});
    if (shot) await shot("edit-dark");
    if (capture) await page.screenshot({path: "docs/assets/edit-connection.png", animations: "disabled"});
  }
  await input("Name").fill("Web server");
  await button("Save Changes").click();
  await page.locator(".tb-tab").getByText("Web server").waitFor();
  await page.locator(".xterm-helper-textarea:focus").waitFor({state:"attached"});
  assert.equal((await calls("connect_host")).length, 1);
  await page.getByTitle("Toggle sidebar").click();
  await page.getByTitle("Edit current connection").click();
  assert.equal(await input("Name").inputValue(), "Web server");
  await input("Host").fill("192.0.2.90");
  await button("Save Changes").click();
  await dialog.getByRole("alert").filter({hasText:"Close all sessions"}).waitFor();
  assert.equal((await calls("save_host")).length, 2);
  await key("Escape");
  assert.equal(await page.locator(".status-address").textContent(), "alex@192.0.2.24");
  await page.getByTitle("Toggle sidebar").click();
  await page.getByTitle("Settings",{exact:true}).click();
  await button("Connections").click();
  await edit("Build server").click();
  assert.equal(await input("Name").inputValue(), "Build server");
  await page.setViewportSize({width:960,height:620});
  await dialog.locator("summary").click();
  await input("Add jump host").selectOption("2");
  await input("Attach to tmux on login").fill("dev");
  assert(await inWindow(button("Save Changes")));
  assert(await inWindow(button("Save and Connect")));
  const tmux = input("Attach to tmux on login");
  assert(await tmux.evaluate(el => {
    const box = el.getBoundingClientRect();
    const viewport = el.closest(".connection-scroll").getBoundingClientRect();
    return box.top >= viewport.top && box.bottom <= viewport.bottom;
  }));
  if (shot) await shot("compact-options");
  await button("Cancel").click();
  await page.setViewportSize({width:1440,height:810});
  await page.locator(".sidebar-search").click();
  await palette.getByRole("button",{name:"Hosts", exact:true}).waitFor();
  assert.equal(await search.getAttribute("aria-expanded"), "false");
  if (shot) {
    await page.locator(".toast").waitFor({state:"hidden"});
    await shot("layers");
  }
  await palette.getByRole("button",{name:"Hosts",exact:true}).click();
  assert.equal(await results.count(), 3);
  await search.fill("192.0.2.36");
  assert.equal(await results.count(), 1);
  assert.match(await results.first().innerText(), /Build server/);
  await key("Escape");
  assert.equal(await search.inputValue(), "");
  await key("Backspace");
  assert.equal(await search.getAttribute("aria-expanded"), "false");
  await search.fill("web");
  assert.match(await results.first().innerText(), /Web server/);
  if (shot) await shot("search-dark");
  await key("Tab");
  assert.equal(await search.inputValue(), "Web server");
  await search.fill("app.py");
  await palette.getByRole("button", { name:"Files", exact:true }).click();
  assert.equal(await results.count(), 1);
  await search.fill("missing-file");
  await palette.getByText("No matching files").waitFor();
  await key("Escape");
  await key("Escape");
  await search.fill("edit build");
  await key("Enter");
  assert.equal(await input("Name").inputValue(), "Build server");
  await key("Escape");
  assert.equal((await calls("connect_host")).length, 1);
  assert.equal((await calls("save_host")).length, 2);
  await page.emulateMedia({colorScheme:"light", reducedMotion:"no-preference"});
  await key("Meta+k");
  await palette.getByRole("button", {name:"Hosts",exact:true}).waitFor();
  await search.fill("split");
  await results.first().waitFor();
  await key("ArrowRight");
  assert.equal(await search.inputValue(), "Split Right");
  await search.fill("split");
  if (shot) {
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
    await shot("search-light");
  }
  await key("Escape");
  await key("Escape");
  await palette.waitFor({state:"detached"});
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
