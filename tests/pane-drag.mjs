import assert from "node:assert/strict";

export async function paneDrag(page, preview) {
  await page.reload();
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).first().click();
  const tabs = page.locator("[data-terminal-tab]");
  const pane = id => page.locator(`[data-pane-id="${id}"]`);
  const title = id => pane(id).locator(".pane-title");
  const terminalIds = () => tabs.evaluateAll(list => list.map(t => t.dataset.terminalTab));
  const add = page.getByTitle("New terminal", { exact: true });
  const open = async name => {
    await add.click();
    await page.locator(".tb-menu").getByText(name, { exact: true }).click();
    await page.locator(".tb-menu").waitFor({ state: "hidden" });
  };
  const move = async (target, x, y) => {
    const box = await target.boundingBox();
    assert(box, "Missing drop target " + target);
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 5 });
  };
  const pickUp = async source => {
    await move(source, .15, .5);
    await page.mouse.down();
  };
  const drop = async (target, x, y, edge, cancel = false) => {
    await move(target, x, y);
    await page.locator(`.pane-drop-zone[data-edge="${edge}"]:visible`).waitFor();
    if (preview && edge === "bottom") await preview("split-preview", true);
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.locator(".pane-drag-hint").waitFor({ state: "detached" });
  };
  const origin = id => pane(id).evaluate(p => [p.style.left, p.style.top]);
  const checkEdges = async (first, second, axis) => {
    const start = await pane(first).boundingBox();
    const end = await pane(second).boundingBox();
    const divider = await page.locator(".pane-divider." + axis).boundingBox();
    const horizontal = axis === "right";
    const pos = horizontal ? "x" : "y";
    const size = horizontal ? "width" : "height";
    assert(divider[size] >= 8, "Leave space to grab the divider");
    assert(Math.abs(start[pos] + start[size] - divider[pos]) < 1);
    assert(Math.abs(divider[pos] + divider[size] - end[pos]) < 1);
    const colors = await page.locator(".terminal-pane:visible").evaluateAll(panes =>
      panes.map(el => {
        const style = getComputedStyle(el);
        return parseFloat(style.borderRadius) && parseFloat(style.borderWidth) && style.borderColor;
      }));
    assert(colors.every(Boolean) && colors[0] !== colors[1], "Rounded panes need distinct focus borders");
  };
  await tabs.first().waitFor();
  await open("Build server");
  await tabs.nth(1).waitFor();
  const [a, b] = await terminalIds();
  // Hovering a terminal tab reveals the terminal even if its SFTP tab has focus.
  await page.getByTitle("SFTP view").click();
  await page.getByText("Open in SFTP Tab", {exact:true}).click();
  await page.locator(".full-files").waitFor();
  await pickUp(tabs.first());
  await move(tabs.nth(1), .5, .5);
  await page.locator(".shell-only").waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.locator(".full-files").waitFor();
  await page.getByTitle("Close SFTP tab").click();
  // A moved terminal must retain the original xterm node, not an empty replacement.
  await page.evaluate(() => { window.originalTerms = Array.from(document.querySelectorAll(".xterm")); });
  await pickUp(tabs.first());
  await drop(tabs.nth(1), .9, .5, "tab");
  assert.deepEqual(await terminalIds(), [b, a]);
  await pickUp(tabs.first());
  await drop(pane(a), .06, .5, "left", true);
  assert.deepEqual(await terminalIds(), [b, a]);
  await pickUp(tabs.first());
  await drop(pane(a), .06, .5, "left");
  assert.equal(await tabs.count(), 1);
  assert.deepEqual(await origin(a), ["50%", "0%"]);
  assert.deepEqual(await origin(b), ["0%", "0%"]);
  await checkEdges(b, a, "right");
  await pickUp(title(b));
  await drop(pane(a), .5, .94, "bottom");
  assert.deepEqual(await origin(b), ["0%", "50%"]);
  await pickUp(title(a));
  await drop(pane(b), .5, .5, "swap");
  assert.deepEqual(await origin(a), ["0%", "50%"]);
  const divider = page.locator(".pane-divider.down");
  await pickUp(divider);
  await move(page.locator(".pane-grid"), .5, .61);
  await page.mouse.up();
  assert.notEqual((await origin(a))[1], "50%");
  await divider.dblclick();
  assert.deepEqual(await origin(a), ["0%", "50%"]);
  await checkEdges(b, a, "down");
  await pickUp(title(b));
  await drop(add, .5, .5, "tab");
  assert.deepEqual(await terminalIds(), [a, b]);
  await pickUp(tabs.first());
  await drop(pane(b), .5, .06, "top");
  assert.deepEqual(await origin(b), ["0%", "50%"]);
  await open("Analytics");
  await tabs.nth(1).waitFor();
  const c = (await terminalIds())[1];
  await pickUp(tabs.first());
  await drop(pane(c), .96, .5, "right");
  assert.equal(await tabs.count(), 1);
  assert.deepEqual(await origin(a), ["50%", "0%"]);
  assert.deepEqual(await origin(b), ["50%", "50%"]);
  // Resizing, re-centering and moving a split must leave the prompts in view.
  await page.waitForFunction(() => document.querySelectorAll(".terminal-pane .xterm-cursor").length === 3);
  if (preview) await preview("split-panes");
  await pickUp(title(c));
  await drop(add, .5, .5, "tab");
  // Dragging the active tab over a background tab temporarily reveals it.
  await pickUp(tabs.nth(1));
  await move(tabs.first(), .5, .5);
  await pane(a).waitFor({ state: "visible" });
  await drop(pane(a), .06, .5, "left");
  assert.deepEqual(await origin(a), ["50%", "0%"]);
  assert.deepEqual(await origin(c), ["0%", "0%"]);
  assert.deepEqual(await origin(b), ["0%", "50%"]);
  assert.equal(await page.locator(".terminal-pane:visible").count(), 3);
  const sizes = () => page.locator(".xterm-rows").evaluateAll(rows => rows.map(el => getComputedStyle(el).fontSize));
  const mod = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control");
  await page.keyboard.press(mod + "+=");
  assert.deepEqual(await sizes(), ["17px", "17px", "17px"]);
  await page.keyboard.press(mod + "+0");
  assert.deepEqual(await sizes(), ["16px", "16px", "16px"]);
  assert(await page.evaluate(() => window.originalTerms.every(t => t.isConnected)));
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c =>
    c.cmd === "disconnect" || c.cmd === "term_write")), []);
}
