import { GlassSelect, type GlassSelectOption } from "./liquid-glass/glass-select";

type Props = {
  label: string;
  options: GlassSelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  hideLabel?: boolean;
  className?: string;
};

export function FormSelect({ label, options, value, onChange, placeholder, disabled, hideLabel, className = "" }: Props) {
  return <GlassSelect className={"glass-ui compact-select form-select " + className}
    label={label} hideLabel={hideLabel} value={value} placeholder={placeholder} disabled={disabled}
    options={options} search={options.length > 8 ? "Search options" : undefined} tempo="quick"
    onValueChange={next => { if (next !== null) onChange(next); }} />;
}
