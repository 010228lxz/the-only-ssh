import assert from "node:assert/strict";

export async function connectionImport(page, preview) {
  const original = page.viewportSize();
  await page.setViewportSize({width:960,height:620});
  await page.reload();
  const button = name => page.getByRole("button", {name, exact:true});
  const check = name => page.getByRole("checkbox", {name, exact:true});
  const field = name => page.getByLabel(name, {exact:true});
  await page.getByTitle("Browse library").click();
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    window.imported = [];
    ipc.invoke = async (cmd, args, options) => {
      if (cmd === "save_host") window.imported.push(args.host);
      const result = await invoke(cmd, args, options);
      if (cmd !== "read_ssh_config") return result;
      const entry = (alias, host_name, proxy_jump = null) => ({
        alias, host_name, proxy_jump, port:22, user:"alex", identity_file:null,
      });
      result.entries.unshift(entry("Private database", "database.internal", "Gateway"),
        entry("Gateway", "gateway.example.org"), entry("Reports", "reports.internal", "missing"));
      result.entries.push(entry("long-name-".repeat(13), "backup.example.org"),
        {...entry("Incomplete", "incomplete.example.org"), user:null},
        entry("Needs gateway", "private.example.org", "Incomplete"),
        {...entry("Invalid port", "bad.example.org"), port:0});
      result.warnings = Array.from({length:5}, (_,i)=>({line:i+1,file:"config",message:"Example warning"}));
      return result;
    };
  });
  await button("New Connection").click();
  const remember = page.getByRole("switch", {name:/Remember password/});
  await page.locator(".cfg-toggle").waitFor();
  assert.equal(await remember.getAttribute("aria-checked"),"false");
  assert(await remember.evaluate(el => el.getBoundingClientRect().bottom <= el.closest(".connection-scroll").getBoundingClientRect().bottom - 12));
  if (preview) await preview("compact-connection");
  assert(await page.locator(".route-options summary").evaluate(el => {
    const scroll = el.closest(".connection-scroll");
    return scroll.scrollTop === 0 && el.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().bottom;
  }), "Connection options should be visible before scrolling");
  await button("Save and Connect").click();
  await page.locator('#host-address:focus[aria-invalid="true"]').waitFor();
  if (preview) await preview("invalid-host");
  await field("Host").fill("draft.example.org");
  await field("Password").fill("mock-secret");
  const open = () => page.locator(".cfg-toggle").click();
  await open();
  assert(await check("Reports").isDisabled());
  assert(await check("Web server").isDisabled());
  for (const name of ["Incomplete", "Needs gateway", "Invalid port"]) assert(await check(name).isDisabled());
  await page.getByText("Username required", {exact:true}).waitFor();
  assert(await button("Use Incomplete in form").isEnabled());
  const all = page.getByRole("checkbox", {name:/Select available hosts/});
  await all.check();
  assert(await button("Import selected (3)").isEnabled());
  assert.deepEqual(await page.evaluate(()=>window.imported), []);
  await all.uncheck();
  await button("Use Web server in form").click();
  await button("Cancel").click();
  await button("Back").click();
  assert.equal(await field("Host").inputValue(),"draft.example.org");
  assert.equal(await field("Password").inputValue(),"mock-secret");
  await open();
  await check("Private database").check();
  assert(await button("Import selected (1)").isDisabled());
  await check("Gateway").check();
  if (preview) await preview("config-review");
  assert(await page.locator(".config-rows").evaluate(el => el.scrollWidth <= el.clientWidth));
  await field("Search SSH config").fill("gateway.example");
  await page.getByText("2 selected · 1 hidden").waitFor();
  await field("Search SSH config").fill("");
  await page.getByRole("combobox",{name:"Destination group"}).click();
  await page.getByRole("option",{name:"Default",exact:true}).click();
  await button("Import selected (2)").click();
  await page.getByText(/2 imported into Default/).waitFor();
  const saved = await page.evaluate(()=>window.imported);
  assert.deepEqual(saved.map(h=>h.name),["Gateway","Private database"]);
  assert.deepEqual(saved[1].jump_ids,["3"]);
  assert(saved.every(h=>h.group==="Default" && !h.save_password));
  if (preview) await preview("config-complete");
  await button("Done").click();
  await button("Cancel").click();
  await page.waitForFunction(()=>document.activeElement.textContent.includes("New Connection") && document.activeElement.tagName==="BUTTON");
  await button("New group").click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(()=>document.activeElement.textContent.includes("New group") && document.activeElement.tagName==="BUTTON");
  await button("New group").click();
  await field("Group name").fill("Production");
  for (const [label, name] of [["First host", /^Web server/], ["Add another host", /^Analytics/]]) {
    await page.getByRole("combobox", {name:label}).click();
    await page.getByRole("option", {name}).click();
  }
  await page.getByText("Move 2 hosts to Production").waitFor();
  await button("Create group").click();
  await page.locator(".host-folder").filter({hasText:"Production"}).click();
  assert.equal(await page.locator(".host-tile").count(), 2);
  await page.setViewportSize(original);
  await page.reload();
}
