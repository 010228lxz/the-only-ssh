// Run after npm run build. Reuse the production UI and isolated desktop fixture.
import { chromium } from "playwright";
import { readFile, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temp = await mkdtemp(join(tmpdir(), "only-ssh-demo-"));
const browser = await chromium.launch({ args: ["--enable-gpu", "--use-angle=metal"] });
try {
  const size = {width:1280, height:800};
  const page = await browser.newPage({
    viewport:size, recordVideo:{dir:temp, size}, colorScheme:"dark", timezoneId:"UTC",
    userAgent:"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
  });
  page.setDefaultTimeout(7000);
  const config = JSON.parse(await readFile("src-tauri/tauri.conf.json"));
  await page.addInitScript(v => window.version = v, config.version);
  const html = (await readFile("dist/index.html","utf8")).replace('<script type="module"',
    '<script type="module" src="/mock.js"></script><script type="module"');
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({body:html, contentType:"text/html"});
    if (path === "/mock.js") return route.fulfill({path:"tests/desktop-mock.js"});
    if (path === "/mocks.js") return route.fulfill({path:"node_modules/@tauri-apps/api/mocks.js"});
    if (path.startsWith("/assets/")) return route.fulfill({path:"dist"+path});
    return route.abort();
  });
  await page.goto("http://localhost/");
  const pause = ms => page.waitForTimeout(ms);
  const label = async text => {
    await page.evaluate(text => {
      let note = document.getElementById("tour");
      if (!note) {
        note = document.createElement("div");
        note.id = "tour";
        note.style.cssText = "pointer-events:none;position:fixed;bottom:32px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#17152e;color:white;border:1px solid #ada0ff;border-radius:18px;padding:15px 26px;font:600 23px system-ui;box-shadow:0 8px 32px #0006;white-space:nowrap";
        document.body.append(note);
      }
      note.textContent = text;
    }, text);
    await pause(1450);
  };
  const click = async item => {
    await item.hover();
    await pause(450);
    await item.click();
    await pause(2300);
  };
  const title = name => page.getByTitle(name,{exact:true}).first();
  const radio = name => page.getByRole("radio",{name,exact:true});
  const host = page.getByText("Web server",{exact:true}).first();
  await host.waitFor();
  await label("01    Connect to a saved host");
  await click(host);
  await label("02    Browse remote files below the shell");
  await click(title("Toggle SFTP"));
  await label("03    Check CPU, memory and disk usage");
  await click(title("Monitor"));
  await label("04    Select app.py and press Space to preview");
  await page.locator(".files-table:visible").getByText("app.py").click();
  await pause(750);
  await page.keyboard.press("Space");
  await page.locator(".source-code").waitFor();
  await pause(3300);
  await label("05    Give the file browser its own tab");
  await click(title("Open in SFTP tab"));
  await title("Hide SFTP").click();
  await label("06    Inspect containers in Server Tools");
  await radio("Server Tools").click();
  await click(radio("Docker"));
  await title("View logs for atlas").waitFor();
  await pause(1600);
  const video = page.video();
  await page.context().close();
  await copyFile(await video.path(),"docs/assets/tour.webm");
} finally {
  await browser.close();
  await rm(temp,{recursive:true,force:true});
}
