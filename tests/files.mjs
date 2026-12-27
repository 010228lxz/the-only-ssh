import assert from "node:assert/strict";

export async function files(page) {
  const title = (name) => page.getByTitle(name, { exact: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const press = (key) => page.keyboard.press(key);
  const row = (name) => page.locator(".files-table:visible").getByText(name, { exact: true });
  const app = row("app.py");
  const bar = await page.locator(".titlebar").evaluate((el) => ({
    height: el.clientHeight,
    centers: [...el.querySelectorAll(".tb-tab-add,.tb-switch-btn,.tb-tab")].map(
      (c) => c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2,
    ),
  }));
  assert.equal(bar.height, 68);
  for (const y of bar.centers) assert.equal(y, 34);
  await app.click();
  await press("Space");
  await page.locator(".hljs-keyword").first().waitFor();
  await button("Edit").click();
  const editor = page.getByLabel("Edit remote file");
  await editor.fill("print('draft')");
  await title("Hide SFTP").click();
  assert.equal(await page.locator(".files-region").evaluate((el) => el.clientHeight), 0);
  await press("Meta+Shift+j");
  await page
    .locator(".tb-tab.active")
    .getByText(/SFTP · Web server/)
    .waitFor();
  assert.equal(await page.locator(".term-region").evaluate((el) => el.clientHeight), 0);
  assert.equal(await editor.inputValue(), "print('draft')");
  await title("Path options").click();
  await button("Bookmark Folder").click();
  await page.locator(".folder-side").getByText("/srv/atlas", { exact: true }).waitFor();
  await page.locator(".tb-tab").first().click();
  await page.locator(".shell-only").waitFor();
  await page.locator(".tb-tab").nth(1).click();
  await title("Dock SFTP").click();
  await page.evaluate(() => (window.conflict = true));
  await editor.focus();
  await press("Meta+s");
  await page.getByText("The remote file changed.", { exact: false }).waitFor();
  await title("Close preview").click();
  await button("Cancel").click();
  assert.equal(await editor.inputValue(), "print('draft')");
  await page.evaluate(() => (window.conflict = false));
  await editor.focus();
  await press("Meta+s");
  await page.waitForFunction(() => window.draft === "print('draft')");
  await title("Close preview").click();
  await app.click();
  await press("Meta+i");
  await page.getByLabel("Mode", { exact: true }).fill("600");
  await button("Apply").click();
  await page.waitForFunction(() =>
    window.calls.some((c) => c.action?.kind === "attributes" && c.action.mode === 384),
  );
  await app.click();
  await press("Enter");
  await page.getByLabel("Rename", { exact: true }).fill("service.py");
  await press("Enter");
  await page.waitForFunction(() =>
    window.calls.some((c) => c.action?.kind === "move" && c.action.to === "/srv/atlas/service.py"),
  );
  await row("assets").click();
  await row("logs").click({ modifiers: ["Shift"] });
  assert.equal(await page.locator(".files-table tr.selected").count(), 3);
  await title("SFTP view").click();
  await page.getByRole("menuitem", { name: "Open in SFTP Tab" }).click();
  await title("Close SFTP tab").click();
  await press("Meta+j");
  await app.waitFor();
  assert.equal(await page.locator(".tb-tab").count(), 1);
  await app.click({ button: "right" });
  await button("Compare Local Folder…").click();
  await page.locator(".directory-diff").getByText("local.txt").waitFor();
  await title("Close comparison").click();
  await app.click();
  await press("Meta+d");
  await page.waitForFunction(() =>
    window.calls.some((c) => c.cmd === "sftp_upload" && c.remote.endsWith("/app copy.py")),
  );
  await app.click();
  await press("Meta+c");
  await title("New terminal").click();
  await page.locator(".tb-menu").getByText("Build server", { exact: true }).click();
  await page.locator(".tb-tab.active").getByText("Build server").waitFor();
  await app.click();
  await press("Meta+v");
  await page.waitForFunction(() =>
    window.calls.some(
      (c) =>
        c.cmd === "sftp_upload" && c.policy === "strict" && c.sessionId !== "demo" && c.remote.endsWith("/app.py"),
    ),
  );
  await page.locator(".tb-tab.active .tb-tab-close").click();
  await page.locator(".tb-tab").nth(1).waitFor({ state: "detached" });
  await app.click();
  await press("Space");
  await title("Open in external editor").click();
  await button("Visual Studio Code").click();
  await button("Open and Sync").click();
  await button("Stop Syncing").waitFor();
  await page.evaluate(() => (window.external = "external edit"));
  await page.waitForFunction(() => window.draft === "external edit");
  await button("Stop Syncing").click();
  await page.locator(".confirm-modal").getByRole("button", { name: "Stop Syncing" }).click();
  await title("Close preview").click();
  await title("Follow Shell").click();
  const osc = (path) =>
    page.evaluate(
      (p) => window.emit("term:data", { session_id: "demo", data: btoa("\x1b]7;file://web-01" + p + "\x07") }),
      path,
    );
  await osc("/srv/atlas/logs");
  await page.locator(".crumb.current").getByText("logs").waitFor();
  await osc("/srv/atlas");
  await app.waitFor();
  await title("Follow Shell").click();
  await page.setViewportSize({ width: 960, height: 620 });
  assert(await page.locator(".files-toolbar").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const size = (sel, prop, value) =>
    page.waitForFunction(([s,p,v]) => document.querySelector(s)[p] === v, [sel,prop,value]);
  await title("Toggle sidebar").click();
  await size(".side-drawer", "clientWidth", 0);
  await title("Toggle sidebar").click();
  await size(".side-drawer", "clientWidth", 272);
  await title("Path options").click();
  await button("Go to Folder…").waitFor();
  assert.equal(await page.locator(".floating-menu").evaluate(el=>getComputedStyle(el).animationDuration),"0.16s");
  await press("Escape");
  await page.locator(".floating-menu").waitFor({state:"detached"});
  await title("Hide SFTP").click();
  await size(".files-region", "clientHeight", 0);
  await press("Meta+j");
  await page.waitForFunction(()=>document.querySelector(".files-region").clientHeight>200);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 810 });
}
