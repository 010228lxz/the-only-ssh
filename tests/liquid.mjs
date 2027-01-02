import assert from "node:assert/strict";

export async function liquid(page, shot, capture) {
  const calls = cmd => page.evaluate(cmd => window.calls.filter(c => c.cmd === cmd), cmd);
  const radio = name => page.getByRole("radio", { name, exact: true });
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
  await page.emulateMedia({reducedMotion:"no-preference"});
  const path = await page.locator(".welcome-tip").evaluate(async trigger => {
    const source = trigger.getBoundingClientRect().toJSON();
    trigger.click();
    await new Promise(requestAnimationFrame);
    const field = document.querySelector(".palette");
    const flight = field.getAnimations().find(a => a.id === "search-flight");
    // Scrub the actual animation so slow frames cannot skip the assertions.
    flight.pause();
    const at = fraction => {
      flight.currentTime = flight.effect.getTiming().duration * fraction;
      return field.getBoundingClientRect().toJSON();
    };
    return { source, start: at(0), end: at(1), midway: at(.4) };
  });
  for (const key of ["x", "y", "width", "height"]) {
    assert(Math.abs(path.start[key] - path.source[key]) < 1, "Search should launch from the clicked button");
  }
  assert(path.start.y > path.midway.y && path.midway.y > path.end.y);
  assert(path.end.width > path.start.width);
  assert(await search.evaluate(el => el === document.activeElement));
  await key("b");
  assert.equal(await search.inputValue(), "b");
  assert.equal(await palette.evaluate(el => el.getAnimations().some(a => a.id === "search-flight")), false);
  await key("Escape");
  await key("Escape");
  await palette.waitFor({state:"detached"});
  assert.equal(await page.locator(".welcome-tip").evaluate(el => getComputedStyle(el).opacity), "1");
  // A slow key list must not recenter the sheet or push fields down after focus.
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (cmd, args, options) => {
      if (cmd !== "managed_keys") return invoke(cmd, args, options);
      window.__TAURI_INTERNALS__.invoke = invoke;
      return new Promise(resolve => {
        window.finishKeyList = () => resolve([{ name: "Example key", path: "/test/example" }]);
      });
    };
  });
  await edit("Web server").click();
  await page.waitForFunction(() => !!window.finishKeyList);
  const editLayout = () => dialog.evaluate(el => {
    const fields = [el, el.querySelector("#key-path"), el.querySelector(".connection-switch"), el.querySelector("footer")];
    return fields.map(node => node.getBoundingClientRect().toJSON());
  });
  const beforeKeys = await editLayout();
  await page.evaluate(() => window.finishKeyList());
  const picker = dialog.getByRole("combobox", { name: "Managed SSH key" });
  await picker.waitFor();
  assert.deepEqual(await editLayout(), beforeKeys);
  assert(await input("Name").evaluate(el => el === document.activeElement));
  await picker.click();
  await page.getByRole("option", { name: "Example key" }).click();
  assert.equal(await input("Private key").inputValue(), "/test/example");
  await button("Cancel").click();
  await page.emulateMedia({reducedMotion:"reduce"});
  await edit("Web server").click();
  assert.equal(await input("Name").inputValue(), "Web server");
  assert.equal(await input("Host").inputValue(), "192.0.2.24");
  assert.equal((await calls("connect_host")).length, 0);
  const save = button("Save Changes");
  const connect = button("Save and Connect");
  const saveBox = await save.boundingBox();
  assert(saveBox.x + saveBox.width < (await connect.boundingBox()).x);
  assert.equal(await save.locator("[data-glass-drop]").count(), 0);
  await connect.locator("[data-glass-drop] svg").waitFor();
  assert(await connect.evaluate(node => node.matches("[data-connect-trigger]")));
  if (shot) await shot("edit-light");
  await input("Port").fill("0");
  await save.click();
  await dialog.getByRole("alert").filter({hasText:"65535"}).waitFor();
  assert(await save.isEnabled());
  assert.equal(await button("Saved").count(), 0);
  await input("Port").fill("2222");
  await input("Passphrase").fill("sample");
  assert(await save.isDisabled());
  assert(await connect.isEnabled());
  await radio("Password").click();
  assert.equal(await input("Password").inputValue(), "");
  await radio("Private Key").click();
  await input("Name").fill("Staging");
  await page.evaluate(() => { window.delaySave = true; });
  await input("Name").press("Enter");
  const saving = button("Saving…");
  await saving.waitFor();
  assert(await saving.isDisabled());
  assert(await connect.isDisabled());
  assert.equal(await button("Saved").count(), 0);
  await saving.press("Enter");
  await page.evaluate(() => window.finishSave());
  const saved = button("Saved");
  await saved.waitFor();
  assert.equal((await saved.boundingBox()).width, saveBox.width);
  assert(await connect.isDisabled());
  await dialog.waitFor({ state: "detached" });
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
    await page.locator('[data-slot="toast-list"] > *').first().waitFor({state:"hidden"});
    if (shot) await shot("edit-dark");
    if (capture) await page.screenshot({path: "docs/assets/edit-connection.png", animations: "disabled"});
  }
  await input("Name").fill("Web server");
  await save.click();
  await saved.waitFor();
  await page.locator(".tb-tab").getByText("Web server").waitFor();
  await page.locator(".xterm-helper-textarea:focus").waitFor({state:"attached"});
  assert.equal((await calls("connect_host")).length, 1);
  await page.getByTitle("Toggle sidebar").click();
  await page.getByTitle("Edit current connection").click();
  assert.equal(await input("Name").inputValue(), "Web server");
  await input("Host").fill("192.0.2.90");
  await save.click();
  await dialog.getByRole("alert").filter({hasText:"Close all sessions"}).waitFor();
  assert(await save.isEnabled());
  assert.equal(await saved.count(), 0);
  assert.equal((await calls("save_host")).length, 2);
  await key("Escape");
  assert.equal(await page.locator(".status-address").textContent(), "alex@192.0.2.24 · 2222");
  await page.getByTitle("Toggle sidebar").click();
  for (const name of ["New terminal", "SFTP view"]) {
    const trigger = button(name);
    const menu = page.getByRole("menu", { name, exact: true });
    await trigger.press("Enter");
    await menu.waitFor();
    await key("ArrowDown");
    await key("Escape");
    await menu.waitFor({ state: "hidden" });
    assert(await trigger.evaluate(el => el === document.activeElement), name);
  }
  await page.getByTitle("Settings",{exact:true}).click();
  await page.getByRole("radio", { name: "Data", exact: true }).click();
  await page.locator(".profile-maintenance summary").click();
  await edit("Build server").click();
  assert.equal(await input("Name").inputValue(), "Build server");
  await page.setViewportSize({width:960,height:620});
  await dialog.locator("summary").click();
  await page.getByRole("combobox", { name: "Add jump host" }).click();
  await page.getByRole("option", { name: /^Analytics/ }).click();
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
  assert.equal(await palette.getAttribute("data-from-search"), null);
  await palette.getByRole("button",{name:"Hosts", exact:true}).waitFor();
  assert.equal(await search.getAttribute("aria-expanded"), "false");
  if (shot) {
    await page.locator('[data-slot="toast-list"] > *').first().waitFor({state:"hidden"});
    await shot("layers");
  }
  await palette.getByRole("button",{name:"Hosts",exact:true}).click();
  assert.equal(await results.count(), 3);
  // Even with reduced motion the kit waits for the droplets to return
  // before exposing the results to pointer input.
  await page.waitForFunction(() => document.querySelector(".palette [data-glass-host]").offsetHeight > 80);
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
  assert.equal(await results.count(), 1);
  // The kit shows filter chips when more than one layer has matches.
  await search.fill("a");
  await palette.getByRole("button", { name:"Files", exact:true }).click();
  await palette.locator('button[aria-label="Files"][aria-pressed=true]').waitFor();
  await search.fill("app.py");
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
  const host = palette.locator("[data-glass-host]");
  await host.waitFor();
  const webgl = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  if (webgl) {
    await palette.locator("[data-glass-ready]").waitFor();
    // Read the kit's own per-frame values. A CSS-only imitation wouldn't
    // report the intermediate positions or the return to a single field.
    await page.evaluate(() => {
      window.glassMotion = [];
      const drop = document.querySelector(".palette [data-glass-drop]");
      function record() {
        if (!drop?.isConnected) return;
        const amount = Number(drop.style.getPropertyValue("--glass-drop-out"));
        if (window.glassMotion.at(-1) !== amount) window.glassMotion.push(amount);
        requestAnimationFrame(record);
      }
      record();
    });
    await page.waitForFunction(() => window.glassMotion.at(-1) >= .99);
  }
  await palette.getByRole("button", {name:"Hosts",exact:true}).waitFor();
  await search.fill("split");
  await results.first().waitFor();
  if (webgl) {
    await page.waitForFunction(() => window.glassMotion.at(-1) <= .01);
    const motion = await page.evaluate(() => window.glassMotion);
    const peak = motion.findIndex(value => value >= .99);
    const between = value => value > .01 && value < .99;
    assert(motion.slice(0,peak).some(between), "Glass droplets should separate");
    assert(motion.slice(peak).some(between), "Glass droplets should merge");
  }
  await key("ArrowRight");
  assert.equal(await search.inputValue(), "Split Right");
  await search.fill("split");
  if (shot) {
    await page.waitForFunction(() => document.querySelector(".palette [data-glass-host]").offsetHeight > 380);
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
    await shot("search-light");
  }
  await key("Escape");
  await key("Escape");
  await palette.waitFor({state:"detached"});
  await page.emulateMedia({reducedMotion:"reduce"});
  await accessibleToggles(page);
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}

async function accessibleToggles(page) {
  const title = name => page.getByTitle(name, { exact: true });
  const monitor = title("Monitor");
  const sftp = title("Toggle SFTP");
  const selected = async button => {
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    assert(await button.evaluate(el => {
      const edge = getComputedStyle(el, "::after");
      return edge.content !== "none" && edge.borderStyle === "solid"
        && parseFloat(edge.borderWidth) >= 2 && edge.borderColor !== getComputedStyle(el).backgroundColor;
    }), `${await button.getAttribute("title")} needs a visible pressed state`);
  };
  await page.emulateMedia({ contrast: "more" });
  try {
    const fill = () => monitor.evaluate(el => getComputedStyle(el).backgroundColor);
    const resting = await fill();
    await monitor.click();
    await sftp.click();
    await title("Follow Shell").click();
    await page.keyboard.press("Meta+f");
    const whole = title("Whole word");
    await whole.press("Space");
    assert.notEqual(await fill(), resting);
    const controls = [monitor, sftp, title("Follow Shell"), whole];
    for (const control of controls) await selected(control);
    if (page.context().browser().browserType().name() === "chromium") {
      await page.emulateMedia({ forcedColors: "active" });
      for (const control of controls) await selected(control);
    }
    assert(await whole.evaluate(el => el.matches(":focus-visible")
      && getComputedStyle(el).outlineStyle === "solid" && parseFloat(getComputedStyle(el).outlineOffset) > 0));
    await page.keyboard.press("Escape");
    await title("Follow Shell").click();
    await sftp.click();
    await monitor.click();
  } finally {
    await page.emulateMedia({ contrast: null, forcedColors: null });
  }
}
