import assert from "node:assert/strict";

export async function glassFallback(page) {
  // Start a new document without WebGL2, keeping 2D canvases available.
  await page.addInitScript(() => {
    if (location.search !== "?fallback") return;
    localStorage.setItem("linuxssh.theme", "system");
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === "webgl2" ? null : getContext.call(this, type, ...args);
    };
  });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("http://localhost/?fallback");
  const popup = page.locator("[data-glass-popup][data-glass-off]");
  const checkLabel = async label => {
    await popup.waitFor();
    const item = popup.getByText(label, { exact: true });
    await item.waitFor();
    assert(await item.evaluate(el => getComputedStyle(el).color === getComputedStyle(document.body).color),
      `${label} should use the app foreground without a rendered glass tone`);
  };

  await page.getByTitle("New terminal", { exact: true }).click();
  await checkLabel("Web server");
  await popup.getByText("Web server", { exact: true }).click();
  await page.getByTitle("SFTP view", { exact: true }).click();
  await checkLabel("Dock Below Terminal");
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await page.getByTitle("Edit current connection").click();
  await page.locator(".route-options summary").click();
  await page.getByRole("combobox", { name: "Add jump host" }).click();
  await checkLabel("Analytics · alex@192.0.2.52");
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator('html[data-theme="light"]').waitFor({ state: "attached" });
  await checkLabel("Analytics · alex@192.0.2.52");
  assert.deepEqual(await page.evaluate(() => window.violations), []);
}
