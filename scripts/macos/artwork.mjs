import {chromium} from "playwright";
import {fileURLToPath} from "node:url";
import {readFile, copyFile} from "node:fs/promises";
import {createRequire} from "node:module";

const local = name => fileURLToPath(new URL(name, import.meta.url));
const site = createRequire(local("../../website/package.json"));
const {version} = JSON.parse(await readFile(local("../../package.json"), "utf8"));
// Freeze the website's Gradient ASCII horizon for Finder's static background.
const {outputFiles} = await site("esbuild").build({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client';
      import GradientASCII from './GradientASCII';
      createRoot(document.querySelector('#sky')).render(
        <GradientASCII cellSize={12} intro={false} speed={0} mouseInteraction={false} />
      );`,
    resolveDir:local("../../website/"), loader:"jsx"
  },
  bundle:true, write:false, outdir:"artwork", jsx:"automatic", minify:true,
});
const browser = await chromium.launch({args:["--enable-gpu","--use-angle=metal"]});
try {
  for (const scale of [1,2]) {
    const page = await browser.newPage({viewport:{width:700,height:408}, deviceScaleFactor:scale, reducedMotion:"reduce"});
    await page.goto(new URL("installer.html",import.meta.url).href);
    await page.locator("#version").evaluate((el,v)=>el.textContent=v,version);
    await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith(".css")).text});
    await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith(".js")).text});
    await page.waitForFunction(()=>document.querySelector("#sky canvas")?.width >= 700);
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    await page.screenshot({path:local(scale===2?"background@2x.png":"background.png")});
    await page.close();
  }
  await copyFile(local("background@2x.png"),local("../../docs/assets/install.png"));
} finally {await browser.close()}
