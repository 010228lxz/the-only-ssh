import assert from "node:assert/strict";
export async function advancedSftp(page, preview) {
  await page.evaluate(() => localStorage.setItem("linuxssh.sidebar", "1"));
  await page.reload();
  const title = (name) => page.getByTitle(name, { exact: true }).filter({ visible: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.locator(".fs-sheet");
  const pane = (i) => page.locator('[data-file-pane="' + i + '"]:visible');
  const file = (i, name) => pane(i).getByText(name, { exact: true });
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await title("SFTP view").click();
  await page.getByRole("menuitem", { name: "Open in SFTP Tab" }).click();
  await page.locator(".full-files").waitFor();
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__.invoke;
    const root = "/Users/demo/atlas";
    const local = ["config", "app.py", "release.tar.gz", "notes.txt"];
    const entry = (dir, name) => ({
      path: dir + "/" + name,
      name,
      is_dir: name === "config",
      is_symlink: false,
      size: 744,
      mtime: 1781447520,
    });
    const items = (dir) =>
      (dir === root ? local : ["settings.json", "shared.ini"]).map((name) => entry(dir, name));
    window.operations = [];
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
      const a = args?.action;
      if (cmd === "local_files" && a.kind === "archive") {
        if (a.action.op === "browse")
          return [
            { name: "config", dir: true, size: 0 },
            { name: "config/dev.json", dir: false, size: 17 },
          ];
        if (a.action.op === "preview") return { text: "preview only" };
        window.operations.push(a.action);
        return;
      }
      if (cmd === "local_path_info")
        return { path: args.dir + "/" + args.name, exists: false, is_dir: false };
      if (cmd === "sftp_list" && args.path === "/srv/atlas/config")
        return { path: args.path, skipped: 0, entries: [entry(args.path, "shared.ini")] };
      if (cmd === "local_pane" || cmd === "file_action") {
        if (a.kind === "list") return { path: a.path || root, entries: items(a.path || root), skipped: 0 };
        if (a.kind === "stat") return entry(root, a.path.split("/").pop());
        if (a.kind === "check")
          return {
            digest: cmd === "file_action" ? "remote" : window.changed ? "changed" : "local",
            next: a.size,
          };
        if (a.kind === "read")
          return {
            content:
              window.example?.[cmd === "file_action" ? 1 : 0] ??
              "from flask import Flask\n" +
                (cmd === "file_action" ? "port = 8000" : "port = 8080") +
                "\n" +
                "# worker\n".repeat(2000),
            revision: "v1",
          };
        if (a.kind === "save" || a.kind === "remove_moved") {
          window.operations.push(a);
          return { revision: "v2" };
        }
      }
      if (cmd === "sftp_upload") window.operations.push(args);
      return ipc(cmd, args, opts);
    };
  });
  await title("Dual pane").click();
  await button("Comparison options").click();
  assert(await page.getByRole("menuitem", { name: "Compare files" }).isDisabled());
  await page.keyboard.press("Escape");
  await file(0, "app.py").click();
  await file(1, "app.py").click();
  await button("Compare files").click();
  await title("Copy change to right").waitFor();
  await title("Collapse unchanged lines").click();
  await dialog.getByText("1992 unchanged lines").first().click();
  await dialog
    .locator(".cmp-editor")
    .first()
    .evaluate((el) => (el.scrollTop = 350));
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".cmp-editor, .cmp-bridge")].every((el) => el.scrollTop === 350),
  );
  await page.keyboard.press("F7");
  await page.waitForFunction(() => document.querySelector(".cmp-editor").scrollTop === 0);
  await title("Copy change to right").click();
  await dialog.getByText("No changes").waitFor();
  await button("Save right").click();
  await dialog.getByText("Saved app.py").waitFor();
  assert(await page.evaluate(() => window.operations[0].content.includes("8080")));
  await title("Close compare files").click();
  await page.evaluate(() => {
    window.example = [false, true].map((remote) =>
      [
        "from flask import Flask, jsonify",
        "from atlas.cache import Cache",
        "",
        "app = Flask(__name__)",
        'app.config["PORT"] = ' + (remote ? 8000 : 8080),
        'app.config["DEBUG"] = False',
        "",
        ...(remote
          ? []
          : ["# Local development overrides", 'app.config.from_pyfile("local.py", silent=True)']),
        'cache = Cache(app, namespace="atlas")',
        "",
        "",
        '@app.get("/health")',
        "def health():",
        ...(remote ? ["    if not cache.ready():", '        return jsonify(status="starting"), 503'] : []),
        '    return jsonify(status="ok")',
        "",
        "",
        '@app.get("/projects")',
        "def projects():",
        '    results = cache.get("projects")',
        "    return jsonify(results" + (remote ? " or []" : "") + ")",
        "",
        "",
        'if __name__ == "__main__":',
        '    app.run(port=app.config["PORT"])',
        "",
      ].join("\n"),
    );
  });
  await button("Compare files").click();
  await dialog.getByText("Change 1 of 4").waitFor();
  if (preview) {
    await preview("file-compare");
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await preview("file-compare-dark");
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
  }
  const original = page.viewportSize();
  await page.setViewportSize({ width: 800, height: 550 });
  assert(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
  );
  if (preview) await preview("file-compact");
  await page.setViewportSize(original);
  await page.keyboard.press("F7");
  await dialog.getByText("Change 2 of 4").waitFor();
  await page.keyboard.press("Shift+F7");
  await dialog.getByText("Change 1 of 4").waitFor();
  await title("Go to change 3").click();
  await dialog.getByText("Change 3 of 4").waitFor();
  await title("Copy change to left").nth(2).click();
  await button("Edit both sides").click();
  assert.match(await dialog.getByLabel("Left file").inputValue(), /cache.ready/);
  assert(
    await dialog.getByLabel("Left file").evaluate((el) => {
      const editor = getComputedStyle(el);
      const numbers = getComputedStyle(el.parentElement.querySelector(".line-nums"));
      return (
        editor.lineHeight === numbers.lineHeight &&
        editor.paddingTop === numbers.paddingTop &&
        editor.fontFamily === numbers.fontFamily &&
        el.selectionStart > 0
      );
    }),
  );
  if (preview) await preview("file-edit");
  await button("Show changes").click();
  await title("Undo last merge").click();
  assert.equal(await button("Save left").isDisabled(), true);
  await title("Maximize comparison").click();
  await title("Restore size").click();
  await title("Close compare files").click();
  await button("Comparison options").click();
  await page.getByRole("menuitem", { name: "Compare folders" }).click();
  await dialog.getByText("config/settings.json", { exact: false }).waitFor();
  assert.equal(await dialog.getByText("config/shared.ini", { exact: false }).count(), 0);
  await button("Scan options").click();
  await dialog.getByLabel("Compare contents").check();
  await button("Scan options").click();
  await button("Scan folders").click();
  await dialog.getByText("config/shared.ini", { exact: true }).first().waitFor();
  await dialog.getByLabel("Action for config/settings.json").selectOption("right");
  await dialog.getByLabel("Action for notes.txt").selectOption("deleteLeft");
  await dialog.getByPlaceholder("Filter paths").fill("settings");
  await dialog.getByText("1 marked for deletion",{exact:false}).first().waitFor();
  await button("Show planned").click();
  await dialog.getByLabel("Action for notes.txt").waitFor();
  await button("Back to filter").click();
  await dialog.getByPlaceholder("Filter paths").fill("");
  await title("Compare files · app.py").click();
  await dialog.getByText("Change 1 of 4").waitFor();
  await title("Close compare files").click();
  assert.equal(await dialog.getByLabel("Action for notes.txt").inputValue(), "deleteLeft");
  if (preview) await preview("folder-compare");
  await page.setViewportSize({ width: 800, height: 550 });
  assert(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
  );
  if (preview) await preview("folder-compact");
  await page.setViewportSize(original);
  await button("Review sync").click();
  await dialog.getByText(/Dry run/).waitFor();
  assert.equal(await button("Apply plan").isDisabled(), true);
  assert.equal(await page.evaluate(() => window.operations.length), 1);
  if (preview) await preview("dry-run");
  await dialog.getByRole("checkbox").check();
  await page.evaluate(() => {
    window.changed = true;
  });
  await button("Apply plan").click();
  await dialog.getByText(/Contents changed/).waitFor();
  assert.equal(await page.evaluate(() => window.operations.length), 1);
  await page.evaluate(() => {
    window.changed = false;
  });
  await button("Scan folders").click();
  await dialog.getByLabel("Action for config/settings.json").selectOption("right");
  await button("Review sync").click();
  await button("Apply plan").click();
  await dialog.getByText(/Applied 1 action\./).waitFor();
  assert.equal(await page.evaluate(() => window.operations.at(-1).remote), "/srv/atlas/config/settings.json");
  await button("Scan options").click();
  await dialog.getByLabel("Ignore patterns").fill("*.ini");
  await button("Scan folders").click();
  await dialog.getByLabel("Action for notes.txt").selectOption("deleteLeft");
  assert.equal(await dialog.getByText("config/shared.ini", { exact: false }).count(), 0);
  await button("Review sync").click();
  await dialog.getByRole("checkbox").check();
  await button("Apply plan").click();
  await dialog.getByText(/Applied 1 action\./).waitFor();
  assert.deepEqual(
    await page.evaluate(() => window.operations.filter((o) => o.kind === "remove_moved").map((o) => o.path)),
    ["/Users/demo/atlas/notes.txt"],
  );
  await title("Close compare folders").click();
  await file(0, "release.tar.gz").dblclick();
  await dialog.getByRole("button", { name: "config", exact: true }).click();
  await button("dev.json").click();
  await dialog.getByText("preview only").waitFor();
  await dialog.getByLabel("Select config/dev.json").check();
  if (preview) await preview("archive");
  await button("Extract 1 item…").click();
  await button("Extract").click();
  await dialog.getByText(/Extracted to/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.operations.at(-1).entries), ["config/dev.json"]);
  await title("Close browse archive").click();
}
