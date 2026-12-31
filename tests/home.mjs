import assert from "node:assert/strict";

export async function home(page, preview) {
  const host = name => page.locator(".welcome-host").filter({ hasText: name });
  const restore = page.locator(".resume-layout button").first();
  const recent = page.locator(".recent-host").filter({ hasText: "Build server" });
  const dialog = page.getByRole("dialog", {name: "Edit Connection"});
  const card = page.locator(".connection-progress");
  const plain = async (selector, button) => {
    await button.hover();
    assert.equal(await page.locator(selector + " [data-glass-host]").count(), 0);
  };
  const fail = async (button, name, kind) => {
    await page.evaluate(kind => window.failures.push({kind, message: "Example failure"}), kind);
    await button.click();
    await dialog.getByRole("alert").filter({hasText:"Example failure"}).waitFor();
    assert.equal(await dialog.getByLabel("Name", {exact:true}).inputValue(), name);
    assert.equal(await card.count(), 0);
    assert.equal(await page.evaluate(() => window.turns), 0);
    await dialog.getByRole("button", {name:"Cancel"}).click();
  };
  const observe = () => page.evaluate(() => {
    window.turns = 0;
    window.transitions = [];
    new MutationObserver(records => {
      for (const record of records) {
        if (record.attributeName === "data-sweep" && record.oldValue == null) {
          window.transitions.push("sweep");
          window.turns++;
        }
        if (record.target.matches(".connecting [data-glass-value]")) {
          const value = Number(record.target.dataset.glassValue);
          const phase = value > 0 && value < 100 ? "sliding" : record.target.dataset.state;
          if (phase !== window.transitions.at(-1)) window.transitions.push(phase);
        }
      }
    }).observe(document.documentElement, {
      subtree:true, attributeFilter:["data-sweep","data-glass-value","data-state"], attributeOldValue:true,
    });
    return !!document.startViewTransition && !!document.createElement("canvas").getContext("webgl2");
  });
  const success = async (button, title) => {
    await page.evaluate(() => { window.delayConnection = true; window.resumeConnection = null; window.transitions = []; });
    const origin = await button.boundingBox();
    await button.click();
    await page.waitForFunction(() => !!window.resumeConnection);
    await card.locator("[data-glass-value][data-state=pending]").waitFor();
    assert.equal(await card.locator("h2").textContent(), title);
    // The optical layer draws beyond the track. Check the visible controls
    // and the card's own scrollbar behavior, independently of its canvas.
    assert(await card.evaluate(el => {
      const box = el.getBoundingClientRect();
      const { overflowX, overflowY } = getComputedStyle(el);
      return ![overflowX, overflowY].some(v => v === "auto" || v === "scroll")
        && [...el.querySelectorAll("h2,p,.progress-slide,button")].every(control => {
          const r = control.getBoundingClientRect();
          return r.left >= box.left && r.top >= box.top && r.right <= box.right && r.bottom <= box.bottom;
        });
    }));
    assert.equal(await page.evaluate(() => window.turns), 0);
    if (preview) await preview("connecting");
    await page.evaluate(() => window.resumeConnection());
    await page.waitForFunction(() => window.transitions.includes("success"));
    const at = await page.locator(".connecting[data-returning]").evaluate(el =>
      ["x","y"].map(axis => parseFloat(el.style.getPropertyValue("--launch-" + axis))));
    assert.deepEqual(at, [origin.x + origin.width / 2, origin.y + origin.height / 2]);
    await card.waitFor({state:"detached"});
    await page.locator("html[data-sweep]").waitFor({state:"detached"});
    const stages = await page.evaluate(() => window.transitions);
    assert(stages.includes("sliding") && stages.includes("pending") && stages.indexOf("pending") < stages.indexOf("success"), stages.join(", "));
    if (supported) {
      assert(stages.indexOf("sweep") > stages.indexOf("success"), stages.join(", "));
      assert.equal(await page.evaluate(() => window.turns), 1);
    }
  };

  // Record a two-tab session whose last pane is local.
  await page.reload();
  const recentKey = "linuxssh.recentHosts";
  const savedRecent = await page.evaluate(k => localStorage.getItem(k), recentKey);
  await host("Web server").click();
  await page.getByTitle("New terminal", {exact:true}).click();
  await page.locator(".tb-menu").getByText("Local Terminal").click();
  await page.getByText("Local shell", {exact:true}).waitFor();
  await page.evaluate(() => localStorage.setItem("linuxssh.recentHosts", '["0","1"]'));
  await page.reload();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const supported = await observe();
  const viewport = page.viewportSize();
  await restore.waitFor();
  for (const height of [620, 720]) {
    await page.setViewportSize({width: 960, height});
    assert(await page.locator(".welcome").evaluate(el => {
      const bounds = selector => el.querySelector(selector).getBoundingClientRect();
      const frame = el.getBoundingClientRect();
      const hosts = bounds(".welcome-group");
      const actions = bounds(".quick-actions");
      const resume = bounds(".resume-layout");
      return hosts.right < actions.left && Math.abs(hosts.top - actions.top) < 1 &&
        bounds(".quick").bottom <= resume.top && resume.bottom <= hosts.top &&
        bounds(".welcome-tip").bottom <= frame.bottom && hosts.bottom <= frame.bottom &&
        el.scrollWidth === el.clientWidth;
    }), "The restore row and both columns should fit the compact welcome screen");
  }
  await page.setViewportSize(viewport);
  await plain(".resume-layout", restore);
  await plain(".welcome-group", host("Analytics"));
  await fail(host("Analytics"), "Analytics", "auth_failed");
  await fail(restore, "Web server", "timeout");

  await page.evaluate(() => { window.delayConnection = true; });
  await restore.click();
  await page.waitForFunction(() => !!window.resumeConnection);
  await card.getByRole("button", {name:"Stop Waiting"}).click();
  const late = await page.evaluate(() => window.resumeConnection());
  await page.waitForFunction(id => window.calls.some(c => c.cmd === "disconnect" && c.sessionId === id), late);
  assert.equal(await page.locator(".tb-tab").count(), 0);
  await success(restore, "Web server");
  await page.getByText("Local shell", {exact:true}).waitFor();
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.cmd === "open_local").length), 1);
  await plain(".recent-hosts", recent);
  await page.evaluate(() => { window.turns = 0; });
  await fail(recent, "Build server", "connect_failed");
  await success(recent, "Build server");
  await page.locator(".tb-tab").getByText("Build server").waitFor();
  await page.emulateMedia({ reducedMotion:"reduce" });
  await page.evaluate(([key, saved]) => {
    if (saved == null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
  }, [recentKey, savedRecent]);
}
