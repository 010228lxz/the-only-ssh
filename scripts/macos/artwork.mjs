import {chromium} from "playwright";
import {fileURLToPath} from "node:url";
const browser = await chromium.launch();
try {
  for (const scale of [1,2]) {
    const page = await browser.newPage({viewport:{width:700,height:408}, deviceScaleFactor:scale});
    await page.goto(new URL("installer.html",import.meta.url).href);
    await page.screenshot({path:fileURLToPath(new URL("background"+(scale===2?"@2x":"")+".png",import.meta.url))});
    await page.close();
  }
} finally { await browser.close(); }
