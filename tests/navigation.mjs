import assert from "node:assert/strict";

// A glass canvas can be wider than the button it paints. Even programmatic
// scrolling (e.g. focusing the last button) must leave the panel in place.
export async function panelLayout(panel) {
  const result = await panel.evaluate(async root => {
    await document.fonts.ready;
    await Promise.allSettled(root.getAnimations().map(a => a.finished));
    const body = root.querySelector(".panel-scroll") ?? root.querySelector(".library-nav");
    const overflow = [];
    for (const node of [root, body, ...body.querySelectorAll(".op-list, .op-log")]) {
      node.scrollLeft = 100;
      if (node.scrollLeft !== 0) overflow.push([node.className, node.scrollLeft]);
    }
    const bounds = node => {
      const { left, width } = node.getBoundingClientRect();
      return [left, width];
    };
    return {
      overflow,
      panel: bounds(root),
      content: bounds(body.firstElementChild),
      labels: Array.from(root.querySelectorAll('[role=radio] > span:last-child'), bounds),
    };
  });
  assert.deepEqual(result.overflow, []);
  assert(result.labels.length > 0);
  return result;
}

export async function navigation(page, preview) {
  const group = name => page.getByRole("radiogroup", { name, exact: true });
  const item = (tabs, name) => tabs.getByRole("radio", { name, exact: true });
  const sidebar = group("Library");
  const tools = group("Server tools sections");
  const auth = group("Authentication method");
  const selected = async (tabs, name) => {
    await item(tabs, name).locator("[data-glass-highlight]").waitFor({ state:"attached" });
    assert.equal(await tabs.getByRole("radio", { checked:true }).count(), 1);
    assert(await item(tabs, name).isChecked());
    assert.equal(await tabs.locator("[data-app-button]").count(), 0);
  };
  const drag = async (tabs, from, to) => {
    const start = item(tabs, from);
    const end = item(tabs, to);
    await start.scrollIntoViewIfNeeded();
    await end.scrollIntoViewIfNeeded();
    if (!await tabs.evaluate(el => el.hasAttribute("data-glass-ready"))) {
      // CSS fallback when the WebView cannot make a WebGL context.
      await end.click();
    } else {
      const a = await start.boundingBox(), b = await end.boundingBox();
      await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width/2, b.y + b.height/2, { steps: 12 });
      await page.waitForFunction(label => document.querySelector('[aria-label="' + label + '"][data-glass-moving]'),
        await tabs.getAttribute("aria-label"));
      assert(await start.isChecked(), "The glass tracks a drag before committing the selection");
      await page.mouse.up();
    }
    await selected(tabs, to);
  };

  await page.reload();
  await page.locator(".welcome-host").filter({hasText:"Web server"}).click();
  await page.locator(".recent-hosts").waitFor();
  const viewport = page.viewportSize();
  const positions = () => page.locator(".tb-brand button, .sidebar-search, .library-nav [role=radio]").evaluateAll(
    controls => controls.map(control => {
      const { x, y, width, height } = control.getBoundingClientRect();
      return [x, y, width, height];
    }));
  for (const height of [890, 810, 620]) {
    await page.setViewportSize({ width: viewport.width, height });
    const terminal = await positions();
    await page.locator(".library-tab").click();
    await page.locator(".library-view").waitFor();
    assert.deepEqual(await positions(), terminal, `Sidebar shifted opening Hosts at height ${height}`);
    await page.locator(".tb-tab").first().click();
    await page.locator(".recent-hosts").waitFor();
    assert.deepEqual(await positions(), terminal, `Sidebar shifted returning to Terminal at height ${height}`);
  }
  await page.setViewportSize(viewport);
  await item(sidebar, "Hosts").click();
  await selected(sidebar, "Hosts");
  const side = page.locator(".sidebar");
  const sideLayout = await panelLayout(side);
  const first = item(sidebar,"Hosts");
  const second = item(sidebar,"Workspaces");
  const a = await first.boundingBox(), b = await second.boundingBox();
  assert(a.x === b.x && a.width === b.width && a.y + a.height <= b.y);
  await first.press("ArrowDown");
  await selected(sidebar, "Workspaces");
  await second.press("ArrowUp");
  await selected(sidebar, "Hosts");
  assert.deepEqual(await panelLayout(side), sideLayout);
  await page.getByRole("searchbox", { name: "Search hosts" }).fill("web");
  const host = page.locator(".host-tile").filter({ hasText: "Web server" });
  const connect = host.locator(".host-connect");
  const bounds = () => host.locator("b, small").evaluateAll(labels =>
    labels.map(el => el.getBoundingClientRect().toJSON()));
  for (const colorScheme of ["dark", "light"]) {
    await page.mouse.move(0, 0);
    await page.getByRole("searchbox", { name: "Search hosts" }).focus();
    await page.emulateMedia({ colorScheme, contrast: colorScheme === "dark" ? "more" : null });
    await page.locator(`html[data-theme="${colorScheme}"]`).waitFor();
    const resting = await bounds();
    await connect.hover();
    await host.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
    assert.deepEqual(await bounds(), resting);
    assert(await host.evaluate(el => {
      const style = getComputedStyle(el);
      const button = el.querySelector(".host-connect");
      return parseFloat(style.borderRadius) > 0 && style.backgroundColor !== "rgba(0, 0, 0, 0)"
        && !button.title && !el.querySelector("canvas") && getComputedStyle(button).backgroundImage === "none";
    }), "Hosts should have one rounded highlight across the full row");
    await connect.focus();
    await page.mouse.move(0, 0);
    await connect.press("Tab");
    assert.deepEqual(await bounds(), resting);
  }
  const webgl = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  if (webgl) {
    // The Settings rename button still uses a lens over a tinted row.
    const checkTone = async button => {
      for (const colorScheme of ["dark", "light"]) {
        await page.mouse.move(0, 0);
        await page.emulateMedia({ colorScheme });
        await page.locator(`html[data-theme="${colorScheme}"]`).waitFor();
        await button.hover();
        await button.and(page.locator("[data-glass-ready]")).waitFor();
        assert.equal(await button.getAttribute("data-glass-tone"), colorScheme);
      }
    };
    await page.getByTitle("Settings", { exact: true }).click();
    await item(group("Settings sections"), "Data").click();
    await page.locator(".profile-maintenance summary").click();
    await checkTone(page.getByRole("button", { name: "Rename Web server", exact: true }));
    await page.getByRole("button", { name: "Done", exact: true }).click();
  }
  await page.emulateMedia({ reducedMotion:"no-preference" });
  if (webgl) await sidebar.and(page.locator("[data-glass-ready]")).waitFor();
  await drag(sidebar, "Hosts", "Snippets");
  await page.getByRole("heading", {name:"Snippets",exact:true}).waitFor();
  assert.deepEqual(await panelLayout(side), sideLayout);
  await item(group("Manage"),"Server Tools").click();
  await selected(tools,"Tunnels");
  await page.emulateMedia({ reducedMotion:"reduce" });
  await item(tools,"Tunnels").press("ArrowRight");
  await selected(tools,"Docker");
  await page.getByTitle("View logs for atlas").waitFor();
  const dock = await tools.boundingBox();
  const ops = page.locator(".ops");
  const toolsLayout = await panelLayout(ops);
  await page.emulateMedia({ reducedMotion:"no-preference" });
  await drag(tools,"Docker","Services");
  await page.getByPlaceholder("Filter systemd services").waitFor();
  assert.deepEqual(await tools.boundingBox(), dock);
  assert.deepEqual(await panelLayout(ops), toolsLayout);
  await item(tools,"Alerts").click();
  await selected(tools,"Alerts");
  assert.deepEqual(await tools.boundingBox(), dock);
  assert.deepEqual(await panelLayout(ops), toolsLayout);
  await page.keyboard.press("Escape");
  await tools.waitFor({state:"detached"});
  await page.locator(".recent-hosts").waitFor();
  await page.getByTitle("New Connection", {exact:true}).click();
  await selected(auth,"Password");
  await page.getByPlaceholder("Enter password").fill("test-only");
  await drag(auth, "Password", "Private Key");
  assert.equal(await page.getByLabel("Passphrase", {exact:true}).inputValue(), "");
  const summary = page.locator(".route-options summary[data-glass-host]");
  await summary.click();
  const jump = page.getByRole("combobox", {name:"Add jump host"});
  await jump.click();
  await page.getByRole("option", {name:/^Analytics/}).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("option", {name:/^Analytics/}).waitFor({state:"hidden"});
  assert(await auth.isVisible());
  await page.getByRole("switch", {name:"Reconnect after network loss"}).click();
  if (preview) await preview("navigation-options");
  await page.getByRole("button", {name:"Cancel", exact:true}).click();
  await page.emulateMedia({ reducedMotion:"reduce" });
  assert.deepEqual(await page.evaluate(() => window.violations), []);
  await compactSelects(page);
}

async function compactSelects(page) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 960, height: 620 });
  await page.goto("http://localhost/?selects");
  await page.getByRole("button", { name: "Edit connection Web server" }).click();
  await page.locator(".route-options summary").click();
  await page.locator(".connection-scroll").evaluate(el => el.scrollTop = el.scrollHeight);
  const trigger = page.getByRole("combobox", { name: "Add jump host" });
  const popup = page.locator("[data-glass-select]");
  await trigger.click();
  const search = popup.getByRole("combobox", { name: "Search jump hosts" });
  await search.waitFor();
  await page.waitForFunction(() => {
    const panel = document.querySelector("[data-glass-select]");
    const list = panel?.querySelector("[role=listbox]");
    if (!list || !list.clientHeight || list.scrollHeight <= list.clientHeight) return false;
    const box = panel.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight && list.scrollWidth === list.clientWidth;
  });
  assert(Math.abs((await popup.boundingBox()).width - (await trigger.boundingBox()).width) < 1);
  await search.fill("Gateway 13");
  await popup.getByRole("option", { name: /^Gateway 13/ }).click();
  await page.locator(".route-chain").getByText(/Gateway 13/).first().waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  // A long session name must truncate inside the trigger without scrolling Monitor horizontally.
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await page.getByTitle("New terminal", { exact: true }).click();
  await page.locator(".tb-menu").getByText(/^Gateway 4 /).click();
  await page.getByTitle("Monitor", { exact: true }).click();
  const controls = page.getByRole("toolbar", { name: "Monitor controls" });
  await controls.waitFor();
  const sidebar = page.locator(".sidebar");
  const initial = await panelLayout(sidebar);
  const buttons = await controls.getByRole("button").all();
  assert.equal(buttons.length, 3);
  for (const button of buttons) {
    const box = await button.boundingBox();
    assert(box.width >= 28 && box.height >= 28);
  }
  await controls.getByTitle("System Info").click();
  await page.locator(".sp-sys").waitFor();
  assert.deepEqual(await panelLayout(sidebar), initial);
  await controls.getByTitle("Show metrics").click();
  await controls.getByTitle("Collapse").click();
  await controls.getByTitle("Expand").click();
  assert.deepEqual(await panelLayout(sidebar), initial);
  await controls.getByTitle("Open full monitor view").click();
  const session = page.getByRole("combobox", { name: "Monitored session" });
  await session.getByText(/^Gateway 4 /).waitFor();
  assert(await session.evaluate(el => {
    const panel = el.closest(".mon-wrap");
    return panel.scrollWidth === panel.clientWidth && el.getBoundingClientRect().right <= innerWidth;
  }));
  await session.click();
  await popup.getByRole("option", { name: "Web server" }).click();
  await page.locator(".mon-host").getByText("Web server").waitFor();
  const processes = page.getByRole("table", { name: "Top processes" });
  const memory = processes.getByRole("columnheader", { name: "Memory" });
  await memory.getByRole("button").click();
  assert.equal(await memory.getAttribute("aria-sort"), "descending");
  const usage = await processes.locator("tbody td:last-child").evaluateAll(cells =>
    cells.map(cell => parseFloat(cell.textContent)));
  assert(usage.length > 1);
  assert.deepEqual(usage, [...usage].sort((a, b) => b - a));
  assert.deepEqual(await page.evaluate(() => window.violations), []);
  await page.setViewportSize(viewport);
  await page.goto("http://localhost/");
}
