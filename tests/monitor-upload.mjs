import assert from "node:assert/strict";

export async function monitorUpload(page) {
  await page.clock.install();
  await page.evaluate(() => {
    localStorage.setItem("linuxssh.sidebar", "1");
    localStorage.setItem("linuxssh.filetree", "0");
  });
  await page.reload();
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const uploaded = [];
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
      if (cmd === "monitor_start" && window.failMonitor) {
        window.failMonitor = false;
        throw new Error("Monitor unavailable");
      }
      const result = await invoke(cmd, args, options);
      if (cmd === "sftp_list") {
        for (const file of uploaded) {
          if (file.sessionId === args.sessionId && file.remote === result.path + "/" + file.name) {
            result.entries.push({ ...result.entries.at(-1), path: file.remote, name: file.name, is_dir: false });
          }
        }
        if (window.holdPath === args.path) {
          window.holdPath = null;
          await new Promise(resolve => { window.releaseListing = resolve; });
        }
      }
      if (cmd !== "sftp_upload") return result;
      // Complete before the task ID returns to the caller, as a small upload can.
      const { sessionId: session_id, remote, local } = args;
      const name = remote.split("/").pop();
      const conflict = name === "retry.txt" && args.policy === "fail";
      if (!conflict) uploaded.push({ ...args, name });
      const task_id = "upload-" + window.calls.length;
      await window.emit("transfer:progress", {
        task_id, kind: "upload", name, total: 1, transferred: conflict ? 0 : 1,
        done: true, skipped: [], skipped_total: 0,
        ...(conflict ? {
          error: "Already exists", error_kind: "already_exists", retry: { session_id, remote, local, conflict: remote },
        } : { error: null, uploaded: { session_id, remote } }),
      });
      return task_id;
    };
  });
  const title = name => page.getByTitle(name, { exact: true });
  const calls = cmd => page.evaluate(cmd => window.calls.filter(c => c.cmd === cmd), cmd);
  const emit = (name, data) => page.evaluate(([name, data]) => window.emit(name, data), [name, data]);
  const table = page.locator(".files-table:visible");
  const file = name => table.getByText(name, { exact: true });
  const warning = page.locator(".side-panel-empty");
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  await title("Monitor").click();
  await title("Inspect processes").waitFor();
  const sid = (await calls("monitor_start"))[0].sessionId;
  await page.evaluate(() => { window.failMonitor = true; });
  await emit("monitor:error", { session_id: sid, error: "Stream closed." });
  await warning.filter({ hasText: "Stream closed." }).waitFor();
  assert.equal(await title("Inspect processes").count(), 0);
  await page.clock.fastForward(2100);
  await warning.filter({ hasText: "Retrying in 4s" }).waitFor();
  await page.clock.fastForward(4100);
  await title("Inspect processes").waitFor();
  await page.clock.fastForward(15100);
  await warning.filter({ hasText: "No recent monitoring data" }).waitFor();
  assert.equal((await calls("monitor_stop")).at(-1).sessionId, sid);
  await page.clock.fastForward(2100);
  await title("Inspect processes").waitFor();
  await title("Monitor").click();

  await title("Toggle SFTP").click();
  await file("app.py").waitFor();
  await title("Upload files").click();
  await file("example").waitFor();
  const position = await page.locator(".files-scroll:visible").evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x: (r.x + 20) * devicePixelRatio, y: (r.y + 50) * devicePixelRatio };
  });
  const drop = (...paths) => emit("tauri://drag-drop", { position, paths });
  const before = (await calls("sftp_list")).length;
  await drop("/local/report.txt", "/local/retry.txt", "/local/notes.txt");
  await file("report.txt").waitFor();
  await file("notes.txt").waitFor();
  assert.equal((await calls("sftp_list")).length, before + 1);
  await page.getByRole("button", { name: "Retry and overwrite" }).click();
  await file("retry.txt").waitFor();

  // A slow refresh must never navigate back to the upload folder.
  await page.evaluate(() => { window.holdPath = "/srv/atlas"; });
  await drop("/local/slow.txt");
  await page.waitForFunction(() => !!window.releaseListing);
  const outstanding = (await calls("sftp_list")).length;
  await drop("/local/another.txt");
  await page.clock.fastForward(250);
  assert.equal((await calls("sftp_list")).length, outstanding);
  await file("logs").dblclick();
  await page.locator(".crumb.current:visible").getByText("logs").waitFor();
  await page.evaluate(() => window.releaseListing());
  await page.clock.fastForward(250);
  await page.locator(".crumb.current:visible").getByText("logs").waitFor();
  await title("Back").click();
  await file("slow.txt").waitFor();
  await file("another.txt").waitFor();

  // Two sessions on one host share a monitor but have independent listings.
  await title("New terminal").click();
  await page.locator(".tb-menu").getByText(/New terminal on this host/).click();
  await page.locator(".tb-tab").nth(1).waitFor();
  await file("app.py").waitFor();
  assert.equal(await file("slow.txt").count(), 0);
  const starts = (await calls("monitor_start")).length;
  const listings = (await calls("sftp_list")).length;
  await emit("transfer:progress", {
    task_id: "late", kind: "upload", name: "late.txt", total: 1, transferred: 1,
    done: true, error: null, skipped_total: 0, uploaded: { session_id: sid, remote: "/srv/atlas/late.txt" },
  });
  await page.clock.fastForward(250);
  const refreshes = (await calls("sftp_list")).slice(listings);
  assert.deepEqual(refreshes.map(c => c.sessionId), [sid]);
  await emit("monitor:error", { session_id: sid, error: "Stream closed." });
  await page.locator(".status-usage").waitFor({ state: "hidden" });
  await emit("term:closed", { session_id: sid, reason: "remote_closed" });
  await page.clock.fastForward(2200);
  const restart = (await calls("monitor_start")).slice(starts);
  assert.equal(restart.length, 1);
  assert.notEqual(restart[0].sessionId, sid);
  await page.locator(".status-usage").getByText("27%").waitFor();
}
