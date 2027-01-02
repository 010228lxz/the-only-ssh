import assert from "node:assert/strict";

export async function versionNine(page,preview) {
  const button=name=>page.getByRole("button",{name,exact:true});
  const radio=name=>page.getByRole("radio",{name,exact:true});
  const field=name=>page.getByLabel(name,{exact:true});
  const calls=cmd=>page.evaluate(cmd=>window.calls.filter(c=>c.cmd===cmd),cmd);
  const original=page.viewportSize();
  await page.setViewportSize({width:960,height:620});
  await page.goto("http://localhost/?nine");
  await button("Favorite Analytics").click();
  await page.reload();
  await button("Unfavorite Analytics").waitFor();
  assert.match(await page.locator(".welcome-host").first().innerText(),/Analytics/);
  if(preview) await preview("favorites");
  await button("View all hosts (3)").click();
  await radio("Favorites").click();
  const tile = page.locator(".host-tile");
  assert.equal(await tile.count(),1);
  const star = tile.getByRole("button", {name:"Unfavorite Analytics", exact:true});
  const unfavorite = async () => {
    const bounds = await star.evaluate(el => {
      const box = node => {
        const {x, y, width, height} = node.getBoundingClientRect();
        return {x, y, width, height, scrollLeft: node.scrollLeft};
      };
      return {
        star: box(el), tile: box(el.closest(".host-tile")),
        grid: box(el.closest(".host-tiles")), library: box(el.closest(".library-view")),
        drawer: box(document.querySelector(".side-drawer")),
        divider: box(document.querySelector(".side-resizer")),
        viewport: [innerWidth, innerHeight],
      };
    });
    const {star: icon, tile, divider} = bounds;
    assert(icon.x >= divider.x + divider.width && icon.x >= tile.x && icon.y >= tile.y &&
      icon.x + icon.width <= tile.x + tile.width && icon.y + icon.height <= tile.y + tile.height,
      "Favorite outside its host tile: " + JSON.stringify(bounds));
    await star.click();
  };
  // The accessibility fallback adds a selection ring to pressed buttons.
  // It must preserve the star's positioning inside its host tile.
  await page.emulateMedia({contrast:"more"});
  try {
    await unfavorite();
  } finally {
    await page.emulateMedia({contrast:null});
  }
  await tile.waitFor({state:"detached"});
  const divider = page.locator(".side-resizer");
  assert.equal(await page.locator(".side-drawer").evaluate(el => el.clientWidth), 200);
  assert.equal(await page.locator(".sidebar-search").innerText(), "Search");
  await divider.hover();
  const box = await divider.boundingBox();
  await page.mouse.down();
  await page.mouse.move(box.x + 270, box.y + 80, {steps:4});
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector(".side-drawer").clientWidth === 440);
  await radio("All").click();
  await button("Favorite Analytics").click();
  await radio("Favorites").click();
  await unfavorite();
  await tile.waitFor({state:"detached"});
  await divider.dblclick();
  await page.waitForFunction(() => document.querySelector(".side-drawer").clientWidth === 200);
  await page.keyboard.press("Escape");
  await button("Import SSH Config").click();
  await page.getByRole("checkbox",{name:"Production",exact:true}).check();
  await button("Import selected (1)").click();
  await button("View imported hosts").click();
  await page.getByText("Imported hosts (1)",{exact:false}).first().waitFor();
  assert.equal(await page.locator(".host-tile").count(),1);
  await page.keyboard.press("Escape");
  await page.locator(".welcome-host").filter({hasText:"Production"}).waitFor();
  await page.reload();
  const quick=field("Quick Connect destination");
  for(const bad of ["ssh -o ProxyCommand=bad server","user@host:65536","ssh host whoami","ssh user@host;id"]){
    await quick.fill(bad);
    await quick.press("Enter");
    await page.locator(".welcome-error").waitFor();
  }
  assert.equal((await calls("connect_host")).length,0);
  await quick.fill("ssh -p 2222 alex@[::1]");
  await quick.press("Enter");
  await button("Connect once").waitFor();
  assert.equal(await field("Host").inputValue(),"::1");
  assert.equal(await field("Port").inputValue(),"2222");
  assert.equal(await field("Username").inputValue(),"alex");
  await radio("Interactive").click();
  assert.equal(await page.locator("#connection-secret").count(),0);
  if(preview) await preview("quick");
  await page.evaluate(()=>{window.delayConnection=true;});
  await button("Connect once").click();
  await page.waitForFunction(()=>!!window.resumeConnection);
  const [attempt]=await calls("connect_host");
  assert.equal(attempt.temporary.auth,"interactive");
  assert.equal(attempt.temporary.save_password,false);
  assert.equal((await calls("save_host")).length,0);
  const prompt=(id,attemptId=attempt.attempt)=>page.evaluate(([id,attempt])=>window.emit("auth:prompt",{
    id, attempt, host:"::1",port:2222,username:"alex",name:"Test login",instructions:"Confirm your identity",
    prompts:id==="a"?[{label:"Account",echo:true},{label:"PIN",echo:false}]:[{label:"Token",echo:false}]
  }),[id,attemptId]);
  await prompt("stale","another-attempt");
  assert.equal(await page.locator(".challenge").count(),0);
  await prompt("a");
  assert.equal(await field("Account").getAttribute("type"),"text");
  assert.equal(await field("PIN").getAttribute("type"),"password");
  await field("Account").fill("demo");
  await field("PIN").fill("test-pin");
  if(preview) await preview("verification");
  await button("Continue").click();
  await page.locator(".challenge").waitFor({state:"detached"});
  assert.deepEqual((await calls("answer_challenge"))[0].answers,["demo","test-pin"]);
  await prompt("b");
  assert.equal(await field("Token").inputValue(),"");
  await field("Token").fill("temporary-code");
  await button("Continue").click();
  await page.evaluate(()=>window.resumeConnection());
  await page.locator(".shell-only").waitFor();
  assert(!await page.evaluate(()=>/test-pin|temporary-code|@quick-/.test(JSON.stringify(localStorage))));
  await page.locator(".tb-tab button").first().click();
  await quick.fill("alex@host.example:2201");
  await quick.press("Enter");
  await radio("Interactive").click();
  await page.evaluate(()=>{window.delayConnection=true;window.resumeConnection=null;});
  await button("Connect once").click();
  await page.waitForFunction(()=>!!window.resumeConnection);
  await prompt("c",(await calls("connect_host")).at(-1).attempt);
  await field("Token").press("Escape");
  await page.locator(".challenge").waitFor({state:"detached"});
  assert.equal((await calls("answer_challenge")).at(-1).answers,null);
  await page.evaluate(()=>window.resumeConnection());
  await page.waitForFunction(()=>window.calls.filter(c=>c.cmd==="disconnect").length>=2);
  await quick.fill("alex@save.example");
  await quick.press("Enter");
  await page.getByRole("switch",{name:"Save as a host"}).click();
  await radio("Private Key").click();
  await field("Private key").fill("~/.ssh/id_ed25519");
  await page.getByRole("switch",{name:"Continue with keyboard-interactive MFA"}).click();
  await button("Save and Connect").click();
  await page.locator(".shell-only").waitFor();
  const saved=(await calls("save_host")).at(-1).host;
  assert(saved.mfa && saved.auth==="key" && !saved.save_password);
  await page.setViewportSize(original);
  await page.evaluate(()=>localStorage.clear());
  await page.goto("http://localhost/");
}
