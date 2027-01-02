import assert from "node:assert/strict";
import { panelLayout } from "./navigation.mjs";

export async function checkDestructiveButton(button) {
  const page = button.page();
  await button.scrollIntoViewIfNeeded();
  if (await page.evaluate(() => matchMedia("(forced-colors: active)").matches)) {
    assert.equal(await button.evaluate(el => getComputedStyle(el).borderStyle), "double");
    return;
  }
  if (await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"))) {
    await button.and(page.locator("[data-glass-ready]")).waitFor();
  }
  const { label, ink, fill } = await button.evaluate(el => {
    // Glass clears the CSS background after drawing the tinted face.
    const style = getComputedStyle(el);
    const canvas = el.querySelector("canvas");
    const rgb = color => color.match(/\d+/g).slice(0, 3).map(Number);
    const fill = el.hasAttribute("data-glass-ready") && getComputedStyle(canvas).visibility === "visible"
      ? Array.from(canvas.getContext("2d").getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data)
      : rgb(style.backgroundColor);
    return { label: el.textContent, ink: rgb(style.color), fill };
  });
  const luminance = rgb => {
    const [r, g, b] = rgb.map(v => v / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  };
  assert(fill[0] > Math.max(fill[1], fill[2]) + 60, `${label} should retain its red fill`);
  const a = luminance(ink), b = luminance(fill);
  assert((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `${label} must stay readable`);
}

export async function appearance(page, shot) {
  const button = (name) => page.getByRole("button", {name, exact:true});
  const choose = (group, name) => page.getByRole("group", {name:group})
    .getByRole("button", {name, exact:true}).click();
  const settings = page.getByTitle("Settings", {exact:true});
  const linked = page.getByRole("switch", {name:"Sync terminal theme with app"});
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
  const section = name => page.getByRole("radio", { name, exact: true });
  const originalSize = page.viewportSize();
  const navigation = page.getByRole("radiogroup", { name: "Settings sections" });
  // Changing sections must not move the selector or the footer, even at
  // the minimum window size and when a long page needs its scrollbar.
  for (const viewport of [{ width: 960, height: 620 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    const modal = page.locator(".settings-modal");
    const layout = await panelLayout(modal);
    const tabs = await navigation.boundingBox();
    const done = await button("Done").boundingBox();
    assert(tabs.y >= 0 && done.y + done.height <= viewport.height);
    for (const name of ["Shortcuts", "Highlights", "Data", "Updates", "Appearance"]) {
      await section(name).click();
      assert(await section(name).isChecked());
      assert.deepEqual(await navigation.boundingBox(), tabs);
      assert.deepEqual(await button("Done").boundingBox(), done);
      assert.deepEqual(await panelLayout(modal), layout);
      if (name === "Shortcuts") {
        const moved = await modal.locator(".settings-page").evaluate(node => {
          node.scrollTop = 100;
          return node.scrollTop;
        });
        assert(moved > 0, "Shortcuts must still scroll vertically");
        assert.deepEqual(await navigation.boundingBox(), tabs);
      }
    }
  }
  await page.setViewportSize(originalSize);
  await section("Data").click();
  await page.locator(".profile-maintenance summary").click();
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await page.locator(`html[data-theme="${colorScheme}"]`).waitFor();
    await page.getByTitle("Delete connection", { exact: true }).first().click();
    const remove = page.locator(".set-host-row").getByRole("button", { name: "Delete", exact: true });
    await checkDestructiveButton(remove);
    if (colorScheme === "dark" && page.context().browser().browserType().name() === "chromium") {
      await page.emulateMedia({ forcedColors: "active" });
      try {
        await checkDestructiveButton(remove);
        assert.notEqual(await button("Cancel").evaluate(el => getComputedStyle(el).borderStyle), "double");
      } finally {
        await page.emulateMedia({ forcedColors: null });
      }
    }
    await button("Cancel").click();
  }
  await section("Appearance").click();
  await section("Appearance").press("ArrowRight");
  assert(await section("Shortcuts").isChecked());
  await page.keyboard.press("ArrowLeft");
  assert(await section("Appearance").isChecked());
  // Once WebGL paints a button its box shadow (including any focus ring) is removed.
  if (await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"))) {
    await navigation.and(page.locator("[data-glass-ready]")).waitFor();
    await page.locator(".settings-modal .glass-primary[data-glass-ready]").waitFor();
  }
  const done = button("Done");
  await done.press("ArrowRight");
  assert(await done.evaluate(el => {
    const style = getComputedStyle(el);
    return el.matches(":focus-visible") && style.outlineStyle === "solid" && parseFloat(style.outlineWidth) >= 2;
  }), "The Settings Done button must show keyboard focus");
  await choose("App theme", "Pure black");
  assert.deepEqual(await pair(), ["black","black"]);
  const themes = page.getByRole("group", { name: "App theme", exact: true });
  const system = themes.getByRole("button", { name: "Follow system" });
  await system.hover();
  await system.press("ArrowRight");
  assert(await system.evaluate(el => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle === "solid"));
  assert.equal(await themes.locator("[data-glass-host], canvas").count(), 0, "Keep app theme previews flat on hover and focus");
  assert.equal(await themes.locator('button[aria-pressed=true] .swatch svg').count(), 1);
  for (const selector of [".titlebar", ".side-drawer", ".terminal-card", ".xterm-scrollable-element", ".settings-modal"]) {
    assert.equal(await color(selector), "rgb(0, 0, 0)", selector);
  }
  if (shot) {
    await button("Done").click();
    await shot("pure-black");
    await settings.click();
  }
  await linked.click();
  assert(!(await linked.isChecked()));
  await choose("Terminal theme", "Light");
  assert.deepEqual(await pair(), ["black","light"]);
  assert.equal(await color(".terminal-card"), "rgb(255, 255, 255)");
  assert.equal(await color(".xterm-scrollable-element"), "rgb(255, 255, 255)");
  await choose("App theme", "Frosted matte glass");
  await choose("Terminal theme", "Pure black");
  // macOS runners can request an opaque version of the glass theme.
  const opaque = await page.evaluate(() =>
    matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)").matches);
  assert.equal(await color(".side-drawer"), opaque ? "rgb(30, 31, 35)" : "rgba(35, 41, 51, 0.8)");
  assert.equal(await color(".terminal-card"), "rgb(0, 0, 0)");
  assert.deepEqual(await pair(), ["glass","black"]);
  await linked.press("Space");
  assert(await linked.isChecked());
  assert.deepEqual(await pair(), ["glass","glass"]);
  assert.equal(await color(".terminal-card"), opaque ? "rgb(16, 22, 31)" : "rgba(16, 22, 31, 0.85)");
  assert.match(await color(".xterm-viewport"), /^rgba\(.*?, 0\)$/);
  assert.match(await color(".xterm-scrollable-element"), /^rgba\(.*?, 0\)$/);
  if (shot) {
    await button("Done").click();
    await shot("frosted-glass");
    await settings.click();
  }
  await linked.click();
  assert(!(await linked.isChecked()));
  assert.deepEqual(await pair(), ["glass","black"]);
  const fontControls = page.getByRole("toolbar", { name: "Terminal font size" });
  await fontControls.getByRole("button", { name: "Decrease font size" }).press("ArrowRight");
  await page.keyboard.press("Enter");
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
  await linked.click();
  assert(await linked.isChecked());
  await button("Done").click();
  if (shot) await shot("terminal-dark");
  await page.emulateMedia({colorScheme:"light"});
  await page.waitForSelector('html[data-ui-theme=light][data-terminal-theme=light]', {state:"attached"});
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
