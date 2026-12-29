import { useRef, useState } from "react";
import { Check, ChevronDown, Minus, Plus, RotateCcw, Trash2, Upload } from "lucide-react";
import { AppButton } from "./AppButton";
import { GlassButton } from "./liquid-glass/glass-button";
import { RangeSlider } from "./liquid-glass/controls/RangeSlider";
import { Switch } from "./liquid-glass/controls/Switch";
import {
  GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator, GlassButtonGroupText,
} from "./liquid-glass/glass-button-group";
import { GlassCounter } from "./liquid-glass/glass-counter";
import { GlassSelect } from "./liquid-glass/glass-select";
import { readScheme } from "../colorScheme";
import {
  adjustFontSize, changeAppearance, DEFAULT_FONT, defaultOptions, MAX_FONT, MIN_FONT, themeNames,
  terminalColors, terminalFont, terminalOpacity, useAppearance, validFont, type ThemePref,
} from "../theme";

function ThemeChoices({ scope, value, scheme }: { scope: "app" | "terminal"; value: ThemePref | null; scheme?: string }) {
  const label = scope === "app" ? "App theme" : "Terminal theme";
  const Choice = scope === "app" ? "button" : AppButton;
  return <section>
    <h3>{label}{scheme && <small title={scheme}>Imported · {scheme}</small>}</h3>
    <div className="theme-choices" data-scope={scope} role="group" aria-label={label}>
      {(Object.keys(themeNames) as ThemePref[]).map(theme => (
        <Choice type="button" {...(scope === "terminal" ? { quiet: true } : {})}
          key={theme} aria-pressed={value === theme} onClick={() =>
          changeAppearance(scope === "app" ? { app: theme } : { terminal: theme, scheme: "" })}>
          <span aria-hidden="true" className={"swatch swatch-" + theme}>
            {scope === "app" ? <span /> : <b>›_</b>}
            {value === theme && <Check size={14} />}
          </span>
          {themeNames[theme]}
        </Choice>
      ))}
    </div>
  </section>;
}

function TerminalOptions() {
  const prefs = useAppearance();
  const { lineHeight, synced, schemes, fontFamily } = prefs;
  const scheme = synced ? "" : prefs.scheme;
  const schemeDefault = synced ? "Follow app theme" : "Use terminal theme";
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
    <div className="slider-option">
      <RangeSlider label="Line spacing" min={1} max={2} step={0.01} color="#16976e"
        value={lineHeight} showValue={false} onChange={lineHeight => changeAppearance({ lineHeight })} />
      <output><GlassCounter value={lineHeight} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} follow />×</output>
    </div>
    <div className="slider-option">
      <RangeSlider label="Background opacity" min={30} max={100} color="#16976e"
        value={opacity} showValue={false} onChange={opacity => changeAppearance({ opacity })} />
      <output><GlassCounter value={opacity} follow />%</output>
    </div>
    <small className="opacity-hint">Your system accessibility settings keep the background opaque.</small>
    <div className="scheme-row">
      <GlassSelect label="Color scheme" className="scheme-choice" value={scheme || null}
        placeholder={schemeDefault} search={schemes.length > 6 ? "Search schemes" : undefined}
        options={[{ value: "", label: schemeDefault }, ...schemes.map(({ name }) => ({ value: name, label: name }))]}
        onValueChange={next => {
          if ((next ?? "") === scheme) return;
          setError("");
          setRemove("");
          changeAppearance({ scheme: next ?? "", synced: false });
        }} />
      <input hidden ref={input} aria-label="Color scheme JSON" type="file" accept=".json,application/json"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void importFile(file);
        }} />
      <GlassButton icon={<Upload />} iconPosition="start" onClick={() => input.current?.click()}>Import JSON</GlassButton>
      {scheme && <GlassButton className="scheme-trash" title="Remove color scheme" aria-label="Remove color scheme"
        onClick={() => setRemove(scheme)}><Trash2 /></GlassButton>}
    </div>
    {error && <small role="alert">{error}</small>}
    {remove && remove === scheme && <div className="scheme-remove">
      <span>Delete “{scheme}” from this device?</span>
      <GlassButton onClick={() => setRemove("")}>Cancel</GlassButton>
      <GlassButton material="tinted" className="danger" onClick={() => {
        setRemove("");
        changeAppearance({ scheme: "", schemes: schemes.filter(s => s.name !== scheme) });
      }}>Delete scheme</GlassButton>
    </div>}
    <small>Import one xterm or Windows Terminal scheme with hex background and foreground colors.
      {synced && " Selecting a scheme turns off theme sync."}</small>
    <GlassButton className="options-reset" icon={<RotateCcw />} iconPosition="start" onClick={() => {
      setFamily("");
      setError("");
      setRemove("");
      changeAppearance(defaultOptions);
    }}>Reset terminal options</GlassButton>
  </div>;
}

export default function Appearance() {
  const prefs = useAppearance();
  const { app, terminal, synced, fontSize, fontFamily, lineHeight } = prefs;
  const colors = terminalColors(prefs);
  const [expanded, setExpanded] = useState(false);
  return <div className="appearance glass-ui">
    <ThemeChoices scope="app" value={app} />
    <Switch label="Sync terminal theme with app" color="#16976e" checked={synced}
      onChange={synced => changeAppearance({ synced })} />
    {!synced && <ThemeChoices scope="terminal" value={prefs.scheme ? null : terminal} scheme={prefs.scheme} />}
    <section>
      <div className="font-stepper">
        <h3>Terminal font size</h3>
        <GlassButtonGroup aria-label="Terminal font size">
          <GlassButtonGroupItem aria-label="Decrease font size" title="Decrease font size" disabled={fontSize <= MIN_FONT}
            onClick={() => adjustFontSize(-1)}><Minus /></GlassButtonGroupItem>
          <GlassButtonGroupText className="font-size-value" aria-live="polite">
            <GlassCounter value={fontSize} follow /> px
          </GlassButtonGroupText>
          <GlassButtonGroupItem aria-label="Increase font size" title="Increase font size" disabled={fontSize >= MAX_FONT}
            onClick={() => adjustFontSize(1)}><Plus /></GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem aria-label="Restore default font size" title="Restore default font size"
            disabled={fontSize === DEFAULT_FONT} onClick={() => adjustFontSize(0)}>
            <RotateCcw /> Reset
          </GlassButtonGroupItem>
        </GlassButtonGroup>
        <GlassButton className="options-toggle" icon={<ChevronDown />} aria-expanded={expanded} title="Font family, spacing, opacity and color schemes"
          onClick={e => {
            const stepper = e.currentTarget.parentElement;
            setExpanded(!expanded);
            if (!expanded) requestAnimationFrame(() => stepper?.scrollIntoView({ block: "start" }));
          }}>Terminal options</GlassButton>
      </div>
      {expanded && <TerminalOptions />}
      {prefs.saveFailed && <p role="alert">Could not save appearance settings. Check available space on this device.</p>}
      <div className="font-preview" style={{fontSize, fontFamily: terminalFont(fontFamily), lineHeight, color: colors.foreground}}>
        <span style={{color: colors.green}}>alex@web-01</span>:<span style={{color: colors.blue}}>~</span>$ ls
        {(expanded || synced) && <span className={expanded ? undefined : "sample-output"}><br/>app.py   <span style={{color:colors.blue}}>assets</span>   README.md<br/>
          <span style={{color: colors.green}}>alex@web-01</span>:<span style={{color: colors.blue}}>~</span>$ </span>}
        <span className="sample-cursor" style={{background: colors.cursor}} />
      </div>
    </section>
  </div>;
}
