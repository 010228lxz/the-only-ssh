# Landing page effects

Run `npm ci && npm run build` here to regenerate `../docs/effects.js` and `../docs/effects.css`. GitHub Pages serves the built assets from main/docs. React and Motion are isolated from the desktop app.

The site uses David Haz’s React Bits [Gradient ASCII](https://reactbits.dev/backgrounds/gradient-ascii), [Decrypted Text](https://reactbits.dev/text-animations/decrypted-text) and [Folder](https://reactbits.dev/components/folder) components under the [React Bits license](../docs/react-bits-license.txt). The components were sourced from [react-bits/src/content](https://github.com/DavidHDev/react-bits/tree/main/src/content).

Refresh imagery from the repository root after building the app. Use simulated hosts only.

```sh
npm run build
shots=$(mktemp -d)
TESTROOT="$shots" npm run screenshots
for name in welcome quick highlights production-broadcast transfer-recovery dual-pane file-compare-dark folder-compare dry-run; do
  cp "$shots/$name.png" docs/assets/
done
node tests/demo.mjs
```
