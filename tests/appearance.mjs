import assert from "node:assert/strict";

export async function appearance(page, shot) {
  const button = (name) => page.getByRole("button", {name, exact:true});
  const choose = (group, name) => page.getByRole("group", {name:group})
    .getByRole("button", {name, exact:true}).click();
  const settings = page.getByTitle("Settings", {exact:true});
  const linked = page.getByRole("checkbox", {name:"Sync terminal theme with app"});
  const pair = () => page.evaluate(() => {
    const {uiTheme, terminalTheme} = document.documentElement.dataset;
    return [uiTheme, terminalTheme];
  });
  const color = selector => page.locator(selector).first().evaluate(el => getComputedStyle(el).backgroundColor);
  const font = () => page.locator(".xterm-rows").first().evaluate(el => getComputedStyle(el).fontSize);
  await page.locator(".term-host .xterm-rows").first().waitFor();
  assert.deepEqual(await pair(), ["light", "light"]);
  await page.evaluate(() => { window.firstTerm = document.querySelector(".xterm"); });
  await settings.click();
  await choose("App theme", "Pure black");
  assert.deepEqual(await pair(), ["black","black"]);
  for (const selector of [".titlebar", ".side-drawer", ".terminal-card", ".xterm-viewport", ".settings-modal"]) {
    assert.equal(await color(selector), "rgb(0, 0, 0)", selector);
  }
  if (shot) {
    await button("Done").click();
    await shot("pure-black");
    await settings.click();
  }
  await linked.uncheck();
  await choose("Terminal theme", "Light");
  assert.deepEqual(await pair(), ["black","light"]);
  assert.equal(await color(".terminal-card"), "rgb(255, 255, 255)");
  assert.equal(await color(".xterm-viewport"), "rgb(255, 255, 255)");
  await choose("App theme", "Frosted matte glass");
  await choose("Terminal theme", "Pure black");
  // macOS runners can request an opaque version of the glass theme.
  const opaque = await page.evaluate(() =>
    matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)").matches);
  assert.equal(await color(".side-drawer"), opaque ? "rgb(30, 31, 35)" : "rgba(35, 41, 51, 0.8)");
  assert.equal(await color(".terminal-card"), "rgb(0, 0, 0)");
  assert.deepEqual(await pair(), ["glass","black"]);
  await linked.check();
  assert.deepEqual(await pair(), ["glass","glass"]);
  assert.equal(await color(".terminal-card"), opaque ? "rgb(16, 22, 31)" : "rgba(16, 22, 31, 0.85)");
  assert.match(await color(".xterm-viewport"), /^rgba\(.*?, 0\)$/);
  if (shot) {
    await button("Done").click();
    await shot("frosted-glass");
    await settings.click();
  }
  await linked.uncheck();
  assert.deepEqual(await pair(), ["glass","black"]);
  await button("Increase font size").click();
  assert.equal(await font(), "17px");
  await button("Decrease font size").click();
  assert.equal(await font(), "16px");
  await button("Increase font size").click();
  if (shot) await shot("appearance");
  await button("Done").click();
  if (shot) await shot("mixed-themes");
  assert(await page.evaluate(() => window.firstTerm === document.querySelector(".xterm")));
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.cmd === "connect_host").length), 1);
  await page.reload();
  await page.locator(".welcome-host").filter({hasText: "Web server"}).click();
  await page.locator(".xterm-rows").first().waitFor();
  assert.deepEqual(await pair(), ["glass","black"]);
  assert.equal(await font(), "17px");
  await settings.click();
  await button("Restore default font size").click();
  assert.equal(await font(), "16px");
  await choose("App theme", "Light");
  await choose("Terminal theme", "Frosted matte glass");
  assert.deepEqual(await pair(), ["light","glass"]);
  await choose("App theme", "Follow system");
  await page.emulateMedia({colorScheme:"dark"});
  await page.waitForSelector('html[data-ui-theme=dark][data-terminal-theme=glass]', {state:"attached"});
  await linked.check();
  await button("Done").click();
  if (shot) await shot("terminal-dark");
  await page.emulateMedia({colorScheme:"light"});
  await page.waitForSelector('html[data-ui-theme=light][data-terminal-theme=light]', {state:"attached"});
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
