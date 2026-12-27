import assert from "node:assert/strict";

// A glass canvas can be wider than the button it paints. Even programmatic
// scrolling (e.g. focusing the last button) must leave the panel in place.
export async function panelLayout(panel) {
  const result = await panel.evaluate(async root => {
    await document.fonts.ready;
    await Promise.allSettled(root.getAnimations().map(a => a.finished));
    const body = root.querySelector(".panel-scroll");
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
  const sidebar = group("Sidebar sections");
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
  await selected(sidebar, "Recent");
  const side = page.locator(".sidebar");
  const sideLayout = await panelLayout(side);
  const first = item(sidebar,"Recent");
  const second = item(sidebar,"Hosts");
  const a = await first.boundingBox(), b = await second.boundingBox();
  assert(a.x === b.x && a.width === b.width && a.y + a.height <= b.y);
  await first.press("ArrowDown");
  await selected(sidebar, "Hosts");
  assert.deepEqual(await panelLayout(side), sideLayout);
  await page.getByPlaceholder("Filter hosts").fill("web");
  const webgl = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  await page.emulateMedia({ reducedMotion:"no-preference" });
  if (webgl) await page.locator(".sidebar-tabs[data-glass-ready]").waitFor();
  await drag(sidebar, "Hosts", "Snippets");
  await page.getByPlaceholder("Filter snippets").waitFor();
  assert.deepEqual(await panelLayout(side), sideLayout);
  await item(sidebar,"Server Tools").click();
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
  await selected(sidebar,"Snippets");
  await item(sidebar,"Recent").click();
  await page.getByTitle("Add host", {exact:true}).click();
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
}
