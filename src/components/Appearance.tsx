import { Check, Minus, Plus, RotateCcw } from "lucide-react";
import {
  adjustFontSize, changeAppearance, DEFAULT_FONT, MAX_FONT, MIN_FONT, themeNames,
  terminalThemes, useAppearance, type ThemePref,
} from "../theme";

function ThemeChoices({ scope, value }: { scope: "app" | "terminal"; value: ThemePref }) {
  const label = scope === "app" ? "App theme" : "Terminal theme";
  return <section>
    <h3>{label}</h3>
    <div className="theme-choices" role="group" aria-label={label}>
      {(Object.keys(themeNames) as ThemePref[]).map(theme => (
        <button key={theme} aria-pressed={value === theme} onClick={() => changeAppearance({ [scope]: theme })}>
          <span aria-hidden="true" className={"swatch swatch-" + theme}>
            {scope === "app" ? <span /> : <b>›_</b>}
            {value === theme && <Check size={14} />}
          </span>
          {themeNames[theme]}
        </button>
      ))}
    </div>
  </section>;
}

export default function Appearance() {
  const { app, terminal, synced, palette, fontSize } = useAppearance();
  const colors = terminalThemes[palette];
  return <div className="appearance">
    <ThemeChoices scope="app" value={app} />
    <label className="sync-themes">
      <input type="checkbox" checked={synced} onChange={e => changeAppearance({ synced: e.target.checked })} />
      Sync terminal theme with app
    </label>
    {!synced && <ThemeChoices scope="terminal" value={terminal} />}
    <section>
      <div className="font-stepper">
        <h3>Terminal font size</h3>
        <button title="Decrease font size" disabled={fontSize <= MIN_FONT} onClick={() => adjustFontSize(-1)}><Minus size={17} /></button>
        <output aria-live="polite">{fontSize} px</output>
        <button title="Increase font size" disabled={fontSize >= MAX_FONT} onClick={() => adjustFontSize(1)}><Plus size={17} /></button>
        <button aria-label="Restore default font size" title="Restore default font size" disabled={fontSize === DEFAULT_FONT} onClick={() => adjustFontSize(0)}><RotateCcw size={16} /> Reset</button>
      </div>
      <div className="font-preview" style={{fontSize, color: colors.foreground}}>
        <span style={{color: colors.green}}>alex@web-01</span>:<span style={{color: colors.blue}}>~</span>$ ls
        <span className="sample-cursor" style={{background: colors.cursor}} />
      </div>
    </section>
  </div>;
}
