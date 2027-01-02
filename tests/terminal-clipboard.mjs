import assert from "node:assert/strict";

export async function terminalClipboard(page) {
  await page.reload();
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  const modifier = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta+" : "Control+Shift+");
  const pane = page.locator(".terminal-pane.focused");
  const terminal = pane.locator(".term-host");
  const calls = cmd => page.evaluate(cmd => window.calls.filter(c => c.cmd === cmd), cmd);
  const copies = () => calls("plugin:clipboard-manager|write_text");
  const writes = () => calls("term_write");
  const row = pane.locator(".xterm-rows > div").filter({ hasText: "Welcome to Ubuntu" });
  await row.waitFor();
  const { x, y, height } = await row.boundingBox();
  const cell = await row.locator("span").first().evaluate(el => el.getBoundingClientRect().width / el.textContent.length);
  const point = n => [x + cell * n, y + height / 2];

  // Hold the clipboard write open while right-clicking. Only the completed
  // selection should be copied, and the paste must wait for it.
  await page.evaluate(() => {
    window.clipboardText = "old";
    window.holdCopy = new Promise(resolve => { window.finishCopy = resolve; });
  });
  await page.mouse.move(...point(0.1));
  await page.mouse.down();
  await page.mouse.move(...point(7.1), { steps: 6 });
  assert.deepEqual(await copies(), []);
  await page.mouse.up();
  assert.deepEqual((await copies()).map(c => c.text), ["Welcome"]);
  await terminal.click({ button: "right" });
  assert.deepEqual(await writes(), []);
  await page.evaluate(() => window.finishCopy());
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "term_write"));
  assert.deepEqual(await writes(), [{ cmd: "term_write", sessionId: "demo", data: "Welcome" }]);
  await page.keyboard.press("Control+c");
  assert.equal((await writes()).at(-1).data, "\x03");

  await page.mouse.dblclick(...point(13));
  assert.deepEqual((await copies()).map(c => c.text), ["Welcome", "Ubuntu"]);
  await page.keyboard.press(modifier + "c");
  assert.equal((await copies()).length, 3);
  await page.keyboard.press(modifier + "f");
  const find = page.getByRole("search", { name: "Find in terminal" });
  const next = find.getByRole("button", { name: "Next match" });
  assert(await next.isDisabled());
  const initial = await find.boundingBox();
  await page.getByPlaceholder("Find in terminal").fill("localhost");
  await page.locator(".term-find [role=status]").getByText("1 of 1").waitFor();
  assert(await next.isEnabled());
  assert.deepEqual(await find.boundingBox(), initial);
  await next.click();
  await find.getByRole("button", { name: "Previous match" }).click();
  await page.keyboard.press("Escape");
  await find.waitFor({ state: "hidden" });
  await terminal.click();
  assert.equal((await copies()).length, 3);

  await page.evaluate(() => { window.clipboardText = "hello\r\nworld"; });
  await page.keyboard.press(modifier + "v");
  assert.deepEqual((await writes()).map(c => c.data), ["Welcome", "\x03", "hello\rworld"]);

  await page.getByTitle("Split terminal", { exact: true }).click();
  await page.getByRole("option").filter({ hasText: "Split Right · Build server" }).click();
  await page.locator(".pane-divider.right").waitFor();
  await page.evaluate(() => { window.clipboardText = "to first pane"; });
  await page.locator('[data-pane-id="demo"] .term-host').click({ button: "right" });
  assert.deepEqual((await writes()).at(-1), { cmd: "term_write", sessionId: "demo", data: "to first pane" });
  assert.equal(await pane.getAttribute("data-pane-id"), "demo");

  // A delayed clipboard read must not send data after switching sessions.
  await page.evaluate(() => {
    window.holdPaste = new Promise(resolve => { window.finishPaste = resolve; });
  });
  await terminal.click({ button: "right" });
  assert.equal((await calls("plugin:clipboard-manager|read_text")).length, 4);
  await page.locator('[data-pane-id="demo2"] .term-host').click();
  await page.evaluate(() => window.finishPaste("stale"));
  assert.equal((await writes()).length, 4);
}
