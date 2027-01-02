import { seedHighlights } from "./highlights.mjs";
import assert from "node:assert/strict";
import { panelLayout } from "./navigation.mjs";

export async function logs(page, preview) {
  const radio = name => page.getByRole("radio", { name, exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const title = name => page.getByTitle(name, { exact: true });
  const output = page.getByRole("region", { name: "Log output" });
  const search = page.getByLabel("Search logs", { exact: true });
  const level = page.getByRole("combobox", { name: "Filter log level" });
  const atEnd = () => output.evaluate(e => e.scrollHeight - e.clientHeight - e.scrollTop < 3);
  await seedHighlights(page);
  await page.reload();
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await radio("Server Tools").click();
  await radio("Docker").click();
  await title("View logs for atlas").waitFor();
  const ops = page.locator(".ops");
  const layout = await panelLayout(ops);
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.adminReads = [];
    window.logText = [
      ...Array.from({ length: 24 }, (_, i) =>
        `09:40:${30 + i}  INFO    GET /health                               200    5ms`),
      "09:41:01  INFO    GET /v1/accounts                          200   18ms",
      "09:41:04  INFO    Scheduled task started · cache refresh",
      "09:41:05  WARN    Cache miss · retry in 2s",
      "09:41:07  INFO    Scheduled task completed",
      "09:41:09  INFO    POST /v1/events                           202   12ms",
      "09:41:12  ERROR   Request failed · upstream timeout",
      "09:41:13  INFO    GET /v1/status                            200   11ms",
      "09:41:14  INFO    GET /v1/accounts                          200   22ms",
      "09:41:15  INFO    GET /health                               200    5ms",
      "09:41:19  DEBUG   Loaded 28 entries",
      "09:41:21  INFO    GET /v1/status                            200   12ms",
      "09:41:24  WARN    Upstream connection restored",
    ].join("\n") + "\n";
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
      if (cmd === "admin") {
        window.adminReads.push(args.action);
        if (args.action.operation === "logs") {
          if (window.failLogRead) throw new Error("Journal unavailable");
          if (window.holdLogRead) return new Promise(resolve => { window.releaseLogs = resolve; });
          return window.logText;
        }
      }
      return invoke(cmd, args, options);
    };
  });

  await title("View logs for atlas").click();
  await output.getByText(/connection restored/).waitFor();
  await page.locator(".log-row [data-highlight]").first().waitFor();
  assert.deepEqual(await panelLayout(ops), layout);
  assert.deepEqual(await page.evaluate(() => window.adminReads[0]),
    { scope: "docker", operation: "logs", id: "abc012345678" });
  assert.ok(await atEnd());
  await page.evaluate(() => { window.logText += "\x1b[32m09:41:27  INFO    Ready\x1b[0m\n"; });
  await output.getByText(/Ready/).waitFor();
  assert.ok(await atEnd());
  assert.equal(await output.getByText(/Cache miss/).count(), 1);
  assert.ok(!(await output.textContent()).includes("\x1b"));
  await page.evaluate(() => { window.holdLogRead = true; });
  await page.keyboard.press("Control+f");
  assert.ok(await search.evaluate(e => document.activeElement === e));
  await search.fill("upstream");
  assert.equal(await output.locator("mark").count(), 2);
  assert.equal(await button("Follow").getAttribute("aria-pressed"), "false");
  await search.press("Enter");
  assert.match(await output.locator("mark[aria-current=true]").locator("..").textContent(), /restored/);
  if (preview) await preview("live-logs");
  await title("Previous matching line").click();
  assert.match(await output.locator("mark[aria-current=true]").locator("..").textContent(), /timeout/);
  await button("Matches only").click();
  assert.equal(await output.locator(".log-row").count(), 2);
  await level.click();
  await page.getByRole("option", { name: "Errors" }).click();
  assert.equal(await output.locator(".log-row").count(), 1);
  assert.match(await output.textContent(), /timeout/);
  await search.fill("[");
  await output.getByText("No lines match these filters").waitFor();
  await search.press("Escape");
  await level.click();
  await page.getByRole("option", { name: "All levels" }).click();
  assert.equal(await level.innerText(), "All levels");
  await output.getByText(/connection restored/).waitFor();
  await button("Follow").click();
  assert.ok(await atEnd());

  // Pause one read mid-flight. Resume must wait for it to release the
  // server's single command slot and must never show its stale result.
  await page.waitForFunction(() => !!window.releaseLogs);
  await button("Pause").click();
  const reads = await page.evaluate(() => window.adminReads.length);
  await button("Resume").click();
  assert.equal(await page.evaluate(() => window.adminReads.length), reads);
  await page.evaluate(() => {
    window.holdLogRead = false;
    window.logText = "INFO  Server ready";
    window.releaseLogs("stale response");
    delete window.releaseLogs;
  });
  await output.getByText("INFO  Server ready").waitFor();
  assert.doesNotMatch(await output.textContent(), /stale/);
  await page.locator(".ops").getByText("Back", { exact: true }).click();
  assert.deepEqual(await panelLayout(ops), layout);
  await radio("Services").click();
  await page.evaluate(() => { window.failLogRead = true; });
  await title("View logs for nginx.service").click();
  await page.getByText("Journal unavailable").waitFor();
  assert.deepEqual(await page.evaluate(() => window.adminReads.at(-1)),
    { scope: "services", operation: "logs", id: "nginx.service" });
  await page.evaluate(() => {
    window.failLogRead = false;
    window.logText = "nginx[220]: worker started";
  });
  await button("Retry").click();
  await output.getByText("nginx[220]: worker started").waitFor();

  // Switching tabs while a read is outstanding queues the next list.
  await page.evaluate(() => { window.holdLogRead = true; });
  await page.waitForFunction(() => !!window.releaseLogs);
  await radio("Docker").click();
  assert.equal(await page.evaluate(() => window.adminReads.at(-1).scope), "services");
  await page.evaluate(() => window.releaseLogs("late journal update"));
  await title("View logs for atlas").waitFor();
  assert.equal(await output.count(), 0);
  assert.ok(await page.evaluate(() => window.adminReads.every(a => ["list", "logs"].includes(a.operation))));
  await title("Close server tools").click();
  await page.evaluate(() => localStorage.removeItem("linuxssh.highlights.v1"));
}
