import assert from "node:assert/strict";

export async function customization(page, preview) {
  const button = name => page.getByRole("button", { name, exact: true });
  const settings = async () => {
    await page.getByTitle("Settings", { exact: true }).click();
    await button("Terminal options").click();
  };
  const linked = page.getByLabel("Sync terminal theme with app");
  const family = page.getByLabel("Font family");
  const spacing = page.getByLabel("Line spacing");
  const opacity = page.getByLabel("Background opacity");
  const scheme = page.getByLabel("Color scheme", { exact: true });
  const importScheme = text => page.getByLabel("Color scheme JSON").setInputFiles({
    name: "example.json", mimeType: "application/json", buffer: Buffer.from(text),
  });
  const rows = page.locator(".xterm-rows").first();
  const height = () => rows.evaluate(el => el.firstElementChild.getBoundingClientRect().height);
  const background = p => p.locator(".terminal-card").evaluate(el => getComputedStyle(el).backgroundColor);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("linuxssh.terminalOptions.v1")));
  const opaque = await page.evaluate(() =>
    matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)").matches);
  await page.evaluate(() => { window.firstTerm = document.querySelector(".xterm"); });
  await settings();
  await family.fill("bad; color: red");
  await page.getByText(/single font name/).waitFor();
  await family.fill("Monaco");
  assert.match(await rows.evaluate(el => getComputedStyle(el).fontFamily), /^["']?Monaco.*monospace/);
  const before = await height();
  await spacing.fill("1.60");
  assert(await height() > before);
  await opacity.fill("80");
  await importScheme("{");
  await page.getByText(/not valid JSON/).waitFor();
  await importScheme('{"foreground":"#abc","background":"url(https://invalid.example)"}');
  await page.getByText(/Use a hex color/).waitFor();
  assert(await linked.isChecked());
  assert.equal((await saved()).schemes.length, 0);
  const ocean = JSON.stringify({ name: "Deep ocean", background: "#18263a", foreground: "#def",
    cursorColor: "#9ad5e9", green: "#9bdfb4", blue: "#90c8fa", brightPurple: "#eac3f8" });
  await importScheme(ocean);
  await page.waitForFunction(() => document.querySelector("#terminal-scheme").value === "Deep ocean");
  assert(!(await linked.isChecked()));
  assert.equal((await saved()).schemes[0].brightMagenta, "#eac3f8");
  assert.equal((await saved()).schemes[0].cursor, "#9ad5e9");
  assert.equal(await page.locator("html").getAttribute("data-ui-theme"), "light");
  const color = opaque ? "rgb(24, 38, 58)" : "rgba(24, 38, 58, 0.8)";
  assert.equal(await background(page), color);
  assert.equal(await rows.evaluate(el => getComputedStyle(el).color), "rgb(221, 238, 255)");
  if (preview) {
    await opacity.blur();
    await page.locator(".font-stepper").evaluate(el => el.scrollIntoView({ block: "start" }));
    await preview("customization");
  }
  await linked.check();
  assert.equal(await scheme.inputValue(), "");
  await linked.uncheck();
  assert.equal(await scheme.inputValue(), "Deep ocean");
  await page.getByRole("group", { name: "Terminal theme" }).getByRole("button", { name: "Dark" }).click();
  assert.equal(await scheme.inputValue(), "");
  await scheme.selectOption("Deep ocean");
  assert(await page.evaluate(() => window.firstTerm === document.querySelector(".xterm")));
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.cmd === "connect_host").length), 1);
  await button("Done").click();
  await page.reload();
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await rows.waitFor();
  assert.equal(await background(page), color);
  await settings();
  assert.equal(await scheme.inputValue(), "Deep ocean");
  assert.equal(await family.inputValue(), "Monaco");
  assert.equal(await spacing.inputValue(), "1.6");
  assert.equal(await opacity.inputValue(), "80");
  await button("Done").click();

  const child = await page.context().newPage();
  child.setDefaultTimeout(5000);
  const errors = [];
  child.on("pageerror", e => errors.push(e.message));
  try {
    await page.getByTitle("Move tab to new window").click();
    await page.waitForFunction(() => window.calls.some(c => c.cmd === "terminal_window" && c.action === "open"));
    const name = await page.evaluate(() => window.calls.find(c => c.cmd === "terminal_window").label);
    await child.goto("http://localhost/?window=" + name);
    await child.locator(".xterm-rows").getByText("alex@web-01", { exact: false }).first().waitFor();
    assert.equal(await background(child), color);
    await settings();
    await family.fill("Menlo");
    await child.waitForFunction(() => getComputedStyle(document.querySelector(".xterm-rows")).fontFamily.startsWith("Menlo"));
    await page.getByTitle("Remove color scheme").click();
    await button("Delete scheme").click();
    await button("Reset terminal options").click();
    await linked.check();
    await child.waitForFunction(() => getComputedStyle(document.querySelector(".terminal-card")).backgroundColor === "rgb(255, 255, 255)");
    assert.equal(await family.inputValue(), "");
    assert.equal(await spacing.inputValue(), "1.32");
    assert.equal(await opacity.inputValue(), "100");
    assert.equal((await saved()).schemes.length, 0);
    await button("Done").click();
    await child.getByRole("button", { name: "Return to main window" }).click();
    await rows.getByText("alex@web-01", { exact: false }).first().waitFor();
    assert.deepEqual(errors, []);
  } finally { await child.close(); }
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
