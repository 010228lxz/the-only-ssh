import assert from "node:assert/strict";

export async function seedHighlights(page) {
  await page.evaluate(() => localStorage.setItem("linuxssh.highlights.v1", JSON.stringify([{
    name: "Errors", pattern: "ERROR", flags: "i", enabled: true, scope: "global",
    style: { color: "#abcdef", bold: true, underline: false },
  }])));
}

export async function highlights(page, preview) {
  const button = name => page.getByRole("button", { name, exact: true });
  const settings = async () => {
    await page.getByTitle("Settings", { exact: true }).click();
    await page.getByRole("radio", { name: "Highlights" }).click();
  };
  await page.locator(".welcome-host").filter({ hasText: "Web server" }).click();
  const pane = page.locator(".terminal-pane.focused");
  const sid = await pane.getAttribute("data-pane-id");
  const write = text => page.evaluate(({sid, text}) =>
    window.emit("term:data", {session_id:sid, data:btoa(text)}), {sid, text});
  const cells = pane.locator(".xterm-rows");
  const marks = cells.locator("[data-highlight]");
  await write("\r\nERROR");
  await cells.getByText("ERROR", {exact:false}).waitFor();
  assert.equal(await marks.count(), 0);
  await settings();
  const pattern = page.getByLabel("Regular expression", {exact:true});
  const sample = page.getByLabel("Test text", {exact:true});
  const live = page.locator(".hl-form pre [data-highlight]");
  await live.first().waitFor();
  const viewport = page.viewportSize();
  await page.setViewportSize({width:960, height:620});
  assert(await button("Add rule").evaluate(button => {
    const panel = button.closest(".settings-page");
    return panel.scrollWidth <= panel.clientWidth &&
      button.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom;
  }), "The default rule editor should fit a short window");
  await page.setViewportSize(viewport);
  await button("Edit test text").click();
  await pattern.fill("[");
  await page.getByText(/Invalid regular expression/).waitFor();
  assert(await button("Add rule").isDisabled());
  await pattern.fill("ERROR");
  await sample.fill("ERROR" + "a".repeat(4096));
  await live.first().waitFor({state:"detached"});
  await pattern.fill("(a+)+$");
  await sample.fill("a".repeat(4000) + "!");
  await page.getByText(/took too long/).waitFor();
  await page.getByRole("combobox", {name:"Add from preset"}).click();
  await page.getByRole("option", {name:"Errors", exact:true}).click();
  await sample.fill("INFO  10.0.0.1   WARN   retry\nERROR  request failed");
  await live.first().waitFor();
  await button("Hide test text").click();
  await page.getByLabel("Underline", {exact:true}).check();
  await button("Add rule").click();
  await page.getByLabel("Enable Errors").waitFor();
  if (preview) await preview("highlights");
  await page.locator(".highlights input[type=file]").setInputFiles({
    name:"bad.json", mimeType:"application/json", buffer:Buffer.from('[{"name":"bad"}]'),
  });
  await page.getByText(/Invalid highlight rule/).waitFor();
  await button("Done").click();
  await marks.first().waitFor();
  await write("\r\n\x1b[3");
  await write("2mER");
  await cells.getByText("ER", {exact:true}).waitFor();
  await write("ROR\x1b[0m plain\x1b]0;ERROR");
  await write("\x07");
  await page.waitForFunction(() => document.querySelectorAll(".xterm-rows [data-highlight]").length === 2);
  assert.equal(await marks.last().evaluate(e => e.style.textDecoration), "underline");
  await write("\x1b[?104");
  await write("9h\x1b[HERROR alternate");
  await cells.getByText(/alternate/).waitFor();
  await marks.first().waitFor({state:"detached"});
  await write("\x1b[?1049l");
  await marks.first().waitFor();
  await settings();
  await page.getByRole("combobox", {name:"Scope",exact:true}).click();
  await page.getByRole("option", {name:/Host · Build server/}).click();
  await button("Save rule").click();
  await button("Export JSON").click();
  const exported = await page.evaluate(() => window.calls.find(c => c.cmd === "export_highlights").rules);
  assert.equal(exported[0].scope, "host:1");
  await marks.first().waitFor({state:"detached"});
  await page.getByTitle("Delete rule", {exact:true}).click();
  await page.locator(".highlights input[type=file]").setInputFiles({
    name:"rules.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(exported)),
  });
  await page.getByLabel("Enable Errors").waitFor();
  await page.getByRole("combobox", {name:"Scope",exact:true}).click();
  await page.getByRole("option", {name:/Tab 1/}).click();
  await button("Save rule").click();
  assert.equal(await page.evaluate(() => localStorage.getItem("linuxssh.highlights.v1")), "[]");
  await button("Done").click();
  await marks.first().waitFor();
  await page.reload();
}
