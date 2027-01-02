import { macInteractions } from "./mac-interactions.mjs";
import { highlights } from "./highlights.mjs";
import { versionNineOne } from "./version-nine-one.mjs";
import { versionNine } from "./version-nine.mjs";
import { connectionImport } from "./connection-import.mjs";
import { advancedSftp } from "./advanced-sftp.mjs";
import { library } from "./library.mjs";
import { versionEight } from "./version-eight.mjs";
import { dualPane } from "./dual-pane.mjs";
import { versionSix } from "./version-six.mjs";
import { navigation } from "./navigation.mjs";
import { home } from "./home.mjs";
import { liquid } from "./liquid.mjs";
import { glassFallback } from "./glass-fallback.mjs";
import { fileRecovery } from "./file-recovery.mjs";
import { broadcastNotifications } from "./broadcast-notifications.mjs";
import { customization } from "./customization.mjs";
import { logs } from "./logs.mjs";
import { tunnelProfiles } from "./tunnel-profiles.mjs";
import { sessionSafety } from "./session-safety.mjs";
import { monitorUpload } from "./monitor-upload.mjs";
import { recoveryWindows } from "./recovery-windows.mjs";
import { appearance } from "./appearance.mjs";
import { paneDrag } from "./pane-drag.mjs";
import { terminalClipboard } from "./terminal-clipboard.mjs";
import { shortcuts } from "./shortcuts.mjs";
import { advanced } from "./advanced.mjs";
import { files } from "./files.mjs";
import { productivity } from "./productivity.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const html = (await readFile("dist/index.html", "utf8"))
  .replace('<script type="module"', '<script type="module" src="/mock.js"></script><script type="module"');
const capture = process.argv.includes("--screenshots");
for (const engine of capture ? [chromium] : [chromium, webkit]) {
  // Chromium's headless software renderer can block the UI for seconds
  // compiling a glass shader. Use the same Metal device as the macOS app.
  const browser = await engine.launch(engine === chromium && process.platform === "darwin"
    ? { args: ["--enable-gpu", "--use-angle=metal"] } : {});
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 810 }, timezoneId: "UTC", colorScheme: "light",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
      reducedMotion: "reduce", deviceScaleFactor: 2,
    });
    // Software rendering on hosted Macs can stall either window while
    // compiling glass shaders. Use one action budget for all pages.
    context.setDefaultTimeout(process.env.CI ? 20000 : 5000);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });
    await page.addInitScript((version) => {
      window.version = version;
      window.violations = [];
      document.addEventListener("securitypolicyviolation", (e) => window.violations.push(e.violatedDirective));
    }, config.version);
    await page.context().route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({
        body: html, contentType: "text/html", headers: { "Content-Security-Policy": config.app.security.csp },
      });
      if (path === "/mock.js") return route.fulfill({ path: "tests/desktop-mock.js" });
      if (path === "/mocks.js") return route.fulfill({ path: "node_modules/@tauri-apps/api/mocks.js" });
      if (path.startsWith("/assets/")) return route.fulfill({ path: "dist" + path });
      return route.abort();
    });
    for (const copy of [true, false]) {
      await page.goto("http://localhost/?migration");
      const setup = page.getByRole("dialog", { name: "Set up separate storage" });
      await setup.getByText("Profiles (3) · Trusted fingerprints (2) · Managed keys (1)").waitFor();
      assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "list_hosts")), false);
      if (!copy) await setup.getByText("Start fresh…").click();
      await page.getByRole("button", {name: copy ? "Import a copy" : "Start fresh", exact:true}).click();
      await page.locator(".welcome-host").first().waitFor();
      assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.cmd === "prepare_storage").map(c => c.copy)), [null, copy]);
    }
    await page.goto("http://localhost/");
    const preview = process.env.TESTROOT ? async (name, dragging = false) => {
      if (!dragging) await page.mouse.move(0,0);
      await page.evaluate(() => document.fonts.ready);
      // Wait for the resize observer, renderer and scrollback reflow.
      await page.evaluate(() => new Promise(done =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
      await page.screenshot({ path: process.env.TESTROOT + "/" + name + ".png", scale: "css" });
    } : null;
    console.log(engine.name() + " storage setup passed");
    await macInteractions(page);
    await highlights(page,preview);
    await versionNine(page,preview);
    console.log(engine.name() + " Favorites and Quick Connect passed");
    await versionNineOne(page,preview);
    await liquid(page, preview, capture);
    await home(page, preview);
    await navigation(page, preview);
    await library(page);
    await connectionImport(page, preview);
    await page.reload();
    await page.getByText("Web server", { exact: true }).click();
    await page.locator(".shell-only").waitFor();
    await page.locator(".recent-hosts").waitFor();
    await appearance(page, preview);
    await customization(page, preview);
    console.log(engine.name() + " appearance and detached window settings passed");
    await shortcuts(page);
    if (preview && !capture) {
      await page.getByTitle("Settings", {exact:true}).click();
      await page.getByRole("radio", {name:"Shortcuts", exact:true}).click();
      await preview("keybindings");
      await page.getByRole("button", {name:"Done", exact:true}).click();
    }
    await page.getByTitle("Toggle SFTP").click();
    await page.getByTitle("Monitor", {exact:true}).click();
    await page.locator(".files-table").getByText("app.py").waitFor();
    await page.locator(".xterm-rows").getByText("localhost:8000", { exact: false }).first().waitFor();
    await page.getByText("/var", { exact: true }).waitFor();
    if (preview) await preview("docked-light");
    await page.mouse.move(0, 0);
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      if (process.env.TESTROOT) await page.screenshot({ path: process.env.TESTROOT + "/" + name + ".png", scale: "css" });
      await page.screenshot({ path: "docs/assets/" + name + ".png", animations: "disabled" });
    };
    const settings = page.getByTitle("Settings", { exact: true });
    if (capture) {
      // Simulate the native overlay outside the WebView only for documentation.
      await page.addStyleTag({ content: `.tb-brand::before {
        content:""; width:13px; height:13px; position:absolute; left:26px;
        background:#ff5f57; box-shadow:20px 0 #febc2e,40px 0 #28c840; border-radius:50%;
      }` });
      await shot("main-light");
      await page.getByRole("radio", {name:"Server Tools",exact:true}).click();
      await page.getByRole("radio", {name:"Docker",exact:true}).click();
      await page.getByTitle("View logs for atlas").waitFor();
      await page.mouse.move(0,0);
      await shot("server-tools");
      await page.keyboard.press("Escape");
      await settings.click();
      await page.getByRole("radio", {name:"Shortcuts", exact:true}).click();
      await page.mouse.move(0, 0);
      await shot("keybindings");
      await page.getByRole("radio", {name:"Appearance", exact:true}).click();
      const linked = page.getByRole("switch", {name:"Sync terminal theme with app"});
      await linked.click();
      await page.getByRole("group", {name:"App theme"}).getByRole("button", {name:"Frosted matte glass"}).click();
      await page.getByRole("group", {name:"Terminal theme"}).getByRole("button", {name:"Pure black"}).click();
      await page.mouse.move(0, 0);
      await shot("settings");
      await linked.click();
      await page.getByRole("button", { name: "Dark" }).click();
      await page.getByRole("button", { name: "Done" }).click();
      await page.mouse.move(0, 0);
      await page.getByTitle("New terminal",{exact:true}).click();
      await page.locator(".tb-menu").getByText("Build server",{exact:true}).click();
      await page.locator(".tb-tab").first().click();
      await page.getByTitle("Follow Shell",{exact:true}).first().click();
      await page.locator(".files-table:visible").getByText("app.py").click();
      await page.keyboard.press("Space");
      await page.locator(".source-code").waitFor();
      await page.mouse.move(0,0);
      await shot("main-dark");
      await page.getByTitle("Open in SFTP tab",{exact:true}).first().click();
      await page.locator(".folder-side").getByText("atlas",{exact:true}).waitFor();
      await page.mouse.move(0,0);
      await shot("sftp");
      await page.getByTitle("Hide SFTP",{exact:true}).first().click();
      await page.getByTitle("Monitor", {exact:true}).click();
      await page.mouse.move(0,0);
      await shot("terminal");
      await page.getByTitle("Monitor", {exact:true}).click();
      await page.keyboard.press("Meta+j");
      await page.getByTitle("Close preview").click();
      await page.getByTitle("Follow Shell",{exact:true}).first().click();
      await page.locator(".tb-tab").nth(1).locator("button").click();
      await page.locator(".tb-tab").nth(1).waitFor({state:"detached"});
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
    await page.getByTitle("Transfers", { exact: true }).click();
    await page.getByRole("button", { name: "Clear completed" }).click();
    await page.keyboard.press("Escape");
    if (capture) {
      await settings.click();
      await page.getByRole("button", { name: "Light" }).click();
      await page.getByRole("button", { name: "Done" }).click();
    }
    await files(page);
    await productivity(page, capture ? shot : null);
    assert.deepEqual(await page.evaluate(() => window.violations), []);
    await advanced(page);
    await paneDrag(page, preview);
    await sessionSafety(page);
    await terminalClipboard(page);
    await versionSix(page, preview);
    await dualPane(page, preview);
    await advancedSftp(page, preview);
    await versionEight(page, preview);
    await recoveryWindows(page, preview);
    await fileRecovery(page, preview);
    await broadcastNotifications(page, preview);
    await logs(page, preview);
    await tunnelProfiles(page, preview);
    await monitorUpload(page);
    assert.deepEqual(await page.evaluate(() => window.violations), []);
    await glassFallback(page);
    assert.deepEqual(errors, []);
    console.log(engine.name() + " passed");
  } finally {
    await browser.close();
  }
}
