import { useRef, useState } from "react";
import { Check, ChevronDown, Minus, Plus, RotateCcw, Trash2, Upload } from "lucide-react";
import { readScheme } from "../colorScheme";
import {
  adjustFontSize, changeAppearance, DEFAULT_FONT, defaultOptions, MAX_FONT, MIN_FONT, themeNames,
  terminalColors, terminalFont, terminalOpacity, useAppearance, validFont, type ThemePref,
} from "../theme";

function ThemeChoices({ scope, value, scheme }: { scope: "app" | "terminal"; value: ThemePref | null; scheme?: string }) {
  const label = scope === "app" ? "App theme" : "Terminal theme";
  return <section>
    <h3>{label}{scheme && <small title={scheme}>Imported · {scheme}</small>}</h3>
    <div className="theme-choices" role="group" aria-label={label}>
      {(Object.keys(themeNames) as ThemePref[]).map(theme => (
        <button key={theme} aria-pressed={value === theme} onClick={() =>
          changeAppearance(scope === "app" ? { app: theme } : { terminal: theme, scheme: "" })}>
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

function TerminalOptions() {
  const prefs = useAppearance();
  const { lineHeight, synced, schemes, fontFamily } = prefs;
  const scheme = synced ? "" : prefs.scheme;
  const opacity = terminalOpacity(prefs);
  const [family, setFamily] = useState(fontFamily);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function importFile(file: File) {
    setError("");
    setRemove("");
    try {
      if (file.size > 64 * 1024) throw new Error("Choose a single scheme under 64 KB.");
      const imported = readScheme(JSON.parse(await file.text()), file.name.replace(/\.json$/i, ""));
      if (!input.current) return;
      const saved = useAppearance.getState().schemes;
      const names = new Set(saved.map(s => s.name));
      const base = imported.name.slice(0, 56);
      for (let i = 2; names.has(imported.name); i++) imported.name = base + " " + i;
      changeAppearance({ schemes: [...saved, imported], synced: false, scheme: imported.name });
    } catch (e) {
      setError(e instanceof SyntaxError ? "The file is not valid JSON." :
        e instanceof Error ? e.message : "Could not read this color scheme.");
    }
  }

  return <div className="terminal-options">
    <label>
      <span>Font family</span>
      <input type="text" placeholder="System monospace" list="terminal-fonts" spellCheck={false}
        value={family} maxLength={96} aria-invalid={!validFont(family)}
        onChange={e => {
          const value = e.target.value;
          setFamily(value);
          if (validFont(value)) changeAppearance({ fontFamily: value.trim() });
        }} />
      <datalist id="terminal-fonts">
        {["Cascadia Code", "Consolas", "Courier New", "Fira Code", "JetBrains Mono", "Menlo", "Monaco", "SF Mono"]
          .map(name => <option key={name} value={name} />)}
      </datalist>
    </label>
    {validFont(family)
      ? <small>Enter an installed monospace font. Unavailable fonts fall back to the system default.</small>
      : <small role="alert">Enter a single font name without quotes or commas.</small>}
    <label>
      <span>Line spacing</span>
      <input type="range" min="1" max="2" step="0.01" aria-label="Line spacing" value={lineHeight}
        onChange={e => changeAppearance({ lineHeight: Number(e.target.value) })} />
      <output>{lineHeight.toFixed(2)}×</output>
    </label>
    <label>
      <span>Background opacity</span>
      <input type="range" min="30" max="100" aria-label="Background opacity" value={opacity}
        onChange={e => changeAppearance({ opacity: Number(e.target.value) })} />
      <output>{opacity}%</output>
    </label>
    <small className="opacity-hint">Your system accessibility settings keep the background opaque.</small>
    <div className="scheme-row">
      <label htmlFor="terminal-scheme">Color scheme</label>
      <select id="terminal-scheme" value={scheme} onChange={e => {
        setError("");
        setRemove("");
        changeAppearance({ scheme: e.target.value, synced: false });
      }}>
        <option value="">{synced ? "Follow app theme" : "Use terminal theme"}</option>
        {schemes.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
      </select>
      <input hidden ref={input} aria-label="Color scheme JSON" type="file" accept=".json,application/json"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void importFile(file);
        }} />
      <button onClick={() => input.current?.click()}><Upload size={15} /> Import JSON</button>
      {scheme && <button title="Remove color scheme" onClick={() => setRemove(scheme)}><Trash2 size={16}/></button>}
    </div>
    {error && <small role="alert">{error}</small>}
    {remove && remove === scheme && <div className="scheme-remove">
      <span>Delete “{scheme}” from this device?</span>
      <button onClick={() => setRemove("")}>Cancel</button>
      <button onClick={() => {
        setRemove("");
        changeAppearance({ scheme: "", schemes: schemes.filter(s => s.name !== scheme) });
      }}>Delete scheme</button>
    </div>}
    <small>Import one xterm or Windows Terminal scheme with hex background and foreground colors.
      {synced && " Selecting a scheme turns off theme sync."}</small>
    <button className="options-reset" onClick={() => {
      setFamily("");
      setError("");
      setRemove("");
      changeAppearance(defaultOptions);
    }}><RotateCcw size={15} /> Reset terminal options</button>
  </div>;
}

export default function Appearance() {
  const prefs = useAppearance();
  const { app, terminal, synced, fontSize, fontFamily, lineHeight } = prefs;
  const colors = terminalColors(prefs);
  const [expanded, setExpanded] = useState(false);
  return <div className="appearance">
    <ThemeChoices scope="app" value={app} />
    <label className="sync-themes">
      <input type="checkbox" checked={synced} onChange={e => changeAppearance({ synced: e.target.checked })} />
      Sync terminal theme with app
    </label>
    {!synced && <ThemeChoices scope="terminal" value={prefs.scheme ? null : terminal} scheme={prefs.scheme} />}
    <section>
      <div className="font-stepper">
        <h3>Terminal font size</h3>
        <button title="Decrease font size" disabled={fontSize <= MIN_FONT} onClick={() => adjustFontSize(-1)}><Minus size={17} /></button>
        <output aria-live="polite">{fontSize} px</output>
        <button title="Increase font size" disabled={fontSize >= MAX_FONT} onClick={() => adjustFontSize(1)}><Plus size={17} /></button>
        <button aria-label="Restore default font size" title="Restore default font size" disabled={fontSize === DEFAULT_FONT} onClick={() => adjustFontSize(0)}><RotateCcw size={16} /> Reset</button>
        <button className="options-toggle" aria-expanded={expanded} title="Font family, spacing, opacity and color schemes"
          onClick={e => {
            const stepper = e.currentTarget.parentElement;
            setExpanded(!expanded);
            if (!expanded) requestAnimationFrame(() => stepper?.scrollIntoView({ block: "start" }));
          }}>Terminal options <ChevronDown size={16} /></button>
      </div>
      {expanded && <TerminalOptions />}
      {prefs.saveFailed && <p role="alert">Could not save appearance settings. Check available space on this device.</p>}
      <div className="font-preview" style={{fontSize, fontFamily: terminalFont(fontFamily), lineHeight, color: colors.foreground}}>
        <span style={{color: colors.green}}>alex@web-01</span>:<span style={{color: colors.blue}}>~</span>$ ls
        {expanded && <><br/>app.py   <span style={{color:colors.blue}}>assets</span>   README.md<br/>
          <span style={{color: colors.green}}>alex@web-01</span>:<span style={{color: colors.blue}}>~</span>$ </>}
        <span className="sample-cursor" style={{background: colors.cursor}} />
      </div>
    </section>
  </div>;
}
