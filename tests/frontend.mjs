import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const html = (await readFile("dist/index.html", "utf8"))
  .replace('<script type="module"', '<script type="module" src="/mock.js"></script><script type="module"');
const capture = process.argv.includes("--screenshots");
for (const engine of capture ? [chromium] : [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1360, height: 900 }, timezoneId: "UTC", colorScheme: "light",
      reducedMotion: "reduce", deviceScaleFactor: 2,
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });
    await page.addInitScript((version) => {
      window.version = version;
      window.violations = [];
      document.addEventListener("securitypolicyviolation", (e) => window.violations.push(e.violatedDirective));
    }, config.version);
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({
        body: html, contentType: "text/html", headers: { "Content-Security-Policy": config.app.security.csp },
      });
      if (path === "/mock.js") return route.fulfill({ path: "tests/desktop-mock.js" });
      if (path === "/mocks.js") return route.fulfill({ path: "node_modules/@tauri-apps/api/mocks.js" });
      if (path.startsWith("/assets/")) return route.fulfill({ path: "dist" + path });
      return route.abort();
    });
    await page.goto("http://localhost/");
    await page.getByText("Web server", { exact: true }).click();
    await page.locator(".files-table").getByText("app.py").waitFor();
    await page.locator(".xterm-rows").getByText("localhost:8000", { exact: false }).first().waitFor();
    await page.getByText("/var", { exact: true }).waitFor();
    await page.mouse.move(0, 0);
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: "docs/assets/" + name + ".png", animations: "disabled" });
    };
    const settings = page.getByTitle("Settings", { exact: true });
    if (capture) {
      await shot("main-light");
      await settings.click();
      await page.getByText("Current version v" + config.version).waitFor();
      await page.mouse.move(0, 0);
      await shot("settings");
      await page.getByRole("button", { name: "Dark" }).click();
      await page.getByRole("button", { name: "Done" }).click();
      await page.mouse.move(0, 0);
      await shot("main-dark");
    }

    const event = (name, payload) => page.evaluate(([n, data]) => window.emit(n, data), [name, payload]);
    const transfers = () => page.evaluate(() => window.calls.filter((c) => ["sftp_upload", "sftp_download"].includes(c.cmd)));
    const position = await page.locator(".files-scroll").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: (r.x + 20) * devicePixelRatio, y: (r.y + 50) * devicePixelRatio };
    });
    const drop = (pos, paths = ["/local/new.txt"]) => event("tauri://drag-drop", { position: pos, paths });
    await event("tauri://drag-over", { position });
    await page.locator(".drop-mask").waitFor();
    await drop({ x: 900, y: 300 }); // terminal
    await page.locator(".drop-mask").waitFor({ state: "hidden" });
    await drop({ x: 180, y: 1260 }); // sidebar
    await settings.click();
    await drop(position);
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByTitle("Open full monitor view").click();
    await drop(position);
    await page.getByText("Back to terminal", { exact: false }).click();
    assert.deepEqual(await transfers(), []);
    await drop(position, ["/local/exists.txt", "/local/new.txt"]);
    await page.getByRole("button", { name: "Overwrite", exact: true }).click();
    assert.deepEqual((await transfers()).map((t) => t.policy), ["overwrite", "fail"]);
    await page.locator(".files-table").getByText("app.py").dblclick();
    assert.equal((await transfers())[2].policy, "fail");
    for (const t of (await transfers()).slice(1)) {
      const kind = t.cmd.slice(5);
      await event("transfer:progress", {
        task_id: kind, done: true, kind, name: t.local.split("/").pop(), error: "already exists",
        error_kind: "already_exists", transferred: 0, total: 0, skipped: [], skipped_total: 0,
        retry: { session_id: t.sessionId, remote: t.remote, local: t.local, conflict: kind === "upload" ? t.remote : t.local },
      });
    }
    await page.getByRole("button", { name: "Retry and overwrite" }).click();
    await page.getByText("/local/app.py", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".confirm-modal").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".sb-transfer-name").innerText(), "Transfer failed: app.py (already exists)");
    const calls = await transfers();
    assert.equal(calls.length, 4);
    assert.deepEqual(calls[3], { ...calls[1], policy: "overwrite" });
    assert.deepEqual(await page.evaluate(() => window.violations), []);
    assert.deepEqual(errors, []);
    console.log(engine.name() + " passed");
  } finally {
    await browser.close();
  }
}
