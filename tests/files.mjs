import assert from "node:assert/strict";
import { checkDestructiveButton } from "./appearance.mjs";

export async function files(page) {
  const title = (name) => page.getByTitle(name, { exact: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const menuItem = (name) => page.getByRole("menuitem", { name, exact: true });
  const fileMenu = page.locator('.file-menu[data-glass-popup][role="menu"]');
  const press = (key) => page.keyboard.press(key);
  const row = (name) => page.locator(".files-table:visible").getByText(name, { exact: true });
  const app = row("app.py");
  const bar = await page.locator(".titlebar").evaluate((el) => ({
    height: el.clientHeight,
    centers: [...el.querySelectorAll(".tb-tab-add,.tb-switch-btn,.tb-tab")].map(
      (c) => c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2,
    ),
  }));
  assert.equal(bar.height, 60);
  for (const y of bar.centers) assert.equal(y, bar.height / 2);
  await title("Show folder tree").click();
  const grip = page.locator(".ft-grip");
  const divider = grip.locator(".ft-grip-line");
  const resting = await divider.boundingBox();
  assert.equal(resting.width, 1);
  assert.equal(await grip.evaluate(el => getComputedStyle(el.previousElementSibling).borderRightWidth), "0px");
  await grip.hover();
  assert.deepEqual(await divider.boundingBox(), resting);
  await title("Hide folder tree").click();
  await app.click();
  await press("Space");
  await page.locator(".hljs-keyword").first().waitFor();
  await button("Edit").focus();
  await press("ArrowRight");
  await title("Open in external editor").and(page.locator(":focus")).waitFor();
  await button("Previous file").focus();
  await press("ArrowRight");
  await button("Next file").and(page.locator(":focus")).waitFor();
  // A rotation can briefly leave the path missing. Keep the last good text
  // visible, label it stale and resume without a manual reload.
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    let reads = 0;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
      if (cmd !== "file_action" || !args.action.tail) return invoke(cmd, args, options);
      reads++;
      if (reads === 2) throw new Error("Log rotated");
      if (reads === 3) window.__TAURI_INTERNALS__.invoke = invoke;
      return { content: reads === 1 ? "before" : "after" };
    };
  });
  await button("Live Tail").click();
  const inspector = page.locator(".inspector:visible");
  await inspector.getByText("Retrying…").waitFor();
  assert.equal((await inspector.locator(".source-code").innerText()).trim(), "before");
  await inspector.getByText("Live · last 64 KiB").waitFor();
  assert.equal((await inspector.locator(".source-code").innerText()).trim(), "after");
  await button("Stop Tail").click();
  await button("Edit").click();
  const editor = page.getByLabel("Edit remote file");
  assert(await button("Save").isDisabled());
  await editor.fill("print('draft')");
  assert(await button("Save").isEnabled());
  assert(await title("Open in external editor").isDisabled());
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
  await menuItem("Bookmark Folder").click();
  await page.locator(".folder-side").getByText("/srv/atlas", { exact: true }).waitFor();
  const folders = page.getByRole("navigation", { name: "Folders" });
  const folder = name => folders.getByRole("button", { name, exact: true });
  await folder("atlas").waitFor();
  assert.equal(await folder("atlas").getAttribute("aria-current"), "location");
  await folder("atlas").press("ArrowLeft");
  await folder("Expand atlas").waitFor();
  assert.equal(await folder("assets").count(), 0);
  await folder("atlas").press("ArrowRight");
  await folder("assets").waitFor();
  await folder("atlas").press("ArrowDown");
  assert(await folder("assets").evaluate(el => el === document.activeElement));
  await press("ArrowLeft");
  assert(await folder("atlas").evaluate(el => el === document.activeElement));
  const bookmarks = page.getByRole("navigation", { name: "Bookmarks" });
  await bookmarks.getByRole("button", { name: "Bookmarks" }).click();
  assert.equal(await bookmarks.getByRole("button", { name: "Home" }).count(), 0);
  await bookmarks.getByRole("button", { name: "Bookmarks" }).click();
  await bookmarks.getByRole("button", { name: "/srv/atlas" }).waitFor();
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
  await menuItem("Compare Local Folder…").click();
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
        c.cmd === "sftp_relay" && c.policy === "strict" && c.sourceId === "demo" && c.sessionId !== "demo" && c.remote.endsWith("/app.py"),
    ),
  );
  await page.locator(".tb-tab.active .tb-tab-close").click();
  await page.locator(".tb-tab").nth(1).waitFor({ state: "detached" });
  await app.click();
  await press("Space");
  await title("Open in external editor").click();
  await menuItem("Visual Studio Code").click();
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
  // Check the short menus with no selection and ample room on screen.
  for (const [name, action] of [
    ["Upload options", "Upload Folder…"],
    ["File actions", "New Folder…"],
    ["Path options", "Go to Folder…"],
  ]) {
    await title(name).click();
    await menuItem(action).waitFor();
    if (name === "File actions") {
      await fileMenu.getByRole("menuitemcheckbox", { name: "Edit on Double-Click" }).waitFor();
    }
    await page.waitForFunction(() => {
      const list = document.querySelector(".file-menu [data-glass-list]");
      return list?.lastElementChild && Number(getComputedStyle(list).opacity) >= 0.99 &&
        Number(getComputedStyle(list.lastElementChild).opacity) >= 0.99;
    });
    const layout = await fileMenu.locator("[data-glass-list]").evaluate((list) => {
      const rows = [...list.querySelectorAll("[role^=menuitem]")].map((row) => {
        const icon = row.querySelector("svg").getBoundingClientRect();
        const range = document.createRange();
        const text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, node =>
          node.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP);
        range.selectNodeContents(text.nextNode());
        const label = range.getBoundingClientRect().left;
        return { icon: icon.left, label, gap: label - icon.right };
      });
      return {
        rows, left: list.getBoundingClientRect().left,
        x: list.scrollWidth - list.clientWidth, y: list.scrollHeight - list.clientHeight,
      };
    });
    assert.equal(layout.x, 0, name + " should fit horizontally");
    assert.equal(layout.y, 0, name + " should fit vertically");
    for (const { icon, label, gap } of layout.rows) {
      assert(icon > layout.left && gap > 0, name + " icon and text padding");
      assert(Math.abs(icon - layout.rows[0].icon) < 1, name + " icon alignment");
      assert(Math.abs(label - layout.rows[0].label) < 1, name + " label alignment");
    }
    await press("Escape");
    await fileMenu.waitFor({ state: "hidden" });
  }
  await page.setViewportSize({ width: 960, height: 620 });
  assert(await page.locator(".files-toolbar").evaluate((el) => el.scrollWidth <= el.clientWidth));
  const focusedMenu = page.locator('[role="menu"][data-open]:focus-within');
  const search = page.getByRole("combobox", { name: "Search commands" });
  for (const name of ["New terminal", "SFTP view", "Path options"]) {
    const trigger = title(name);
    await trigger.click();
    await focusedMenu.waitFor();
    await press("Meta+k");
    await search.waitFor();
    // Check the DOM directly: making the window inert hides its menus from
    // role queries but does not remove a popover from the top layer.
    assert.equal(await page.locator('[role="menu"]:visible').count(), 0, name);
    assert.equal(await trigger.getAttribute("aria-expanded"), "false", name);
    assert(await search.evaluate(el => el === document.activeElement), name);
    await press("Escape");
    await search.waitFor({ state: "detached" });
    assert.equal(await page.locator('[role="menu"][data-open]').count(), 0, name);
  }
  const removals = () => page.evaluate(() => window.calls.filter(c => c.cmd === "sftp_remove").length);
  const beforeDelete = await removals();
  const appRow = page.locator(".files-table:visible tr").filter({ hasText: "app.py" });
  await appRow.getByTitle("Delete", { exact: true }).click();
  const confirm = appRow.getByTitle("Click again to confirm deletion");
  await confirm.hover();
  await checkDestructiveButton(confirm);
  assert(await confirm.evaluate(el => {
    const button = el.getBoundingClientRect(), cell = el.closest("td").getBoundingClientRect();
    return button.left >= cell.left && button.right <= cell.right;
  }));
  // Selecting the row cancels confirmation and adds enough commands to require scrolling.
  await app.click();
  await confirm.waitFor({ state: "detached" });
  assert.equal(await removals(), beforeDelete);
  await title("File actions").click();
  await focusedMenu.getByRole("menuitem", { name: "Rename" }).waitFor();
  await press("End");
  await page.waitForFunction(() => {
    const menu = document.querySelector(".file-menu[data-glass-popup]");
    const list = menu?.querySelector("[data-glass-list]");
    if (!list || !list.lastElementChild?.hasAttribute("data-highlighted")) return false;
    const box = menu.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight && list.scrollWidth === list.clientWidth &&
      list.scrollTop > 0 && list.lastElementChild.getBoundingClientRect().bottom <= box.bottom;
  });
  await press("Escape");
  await fileMenu.waitFor({ state: "hidden" });
  assert(await app.evaluate(el => el.closest("tr").classList.contains("selected")));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const size = (sel, prop, value) =>
    page.waitForFunction(([s,p,v]) => document.querySelector(s)[p] === v, [sel,prop,value]);
  await title("Toggle sidebar").click();
  await size(".side-drawer", "clientWidth", 0);
  await title("Toggle sidebar").click();
  await size(".side-drawer", "clientWidth", 200);
  await title("Path options").press("Enter");
  await menuItem("Go to Folder…").waitFor();
  await fileMenu.locator(":scope > canvas").waitFor({ state: "attached" });
  await press("ArrowDown");
  await press("Escape");
  await fileMenu.waitFor({ state: "hidden" });
  assert(await title("Path options").evaluate(el => el === document.activeElement));
  await title("Hide SFTP").click();
  await size(".files-region", "clientHeight", 0);
  await press("Meta+j");
  await page.waitForFunction(()=>document.querySelector(".files-region").clientHeight>200);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 810 });
}
