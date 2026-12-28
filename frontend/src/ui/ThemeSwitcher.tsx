import { Monitor, Moon, Sun } from "lucide-react";
import { setTheme, useDark, useTheme } from "./theme";

const options = [
  ["system", "System", Monitor],
  ["light", "Light", Sun],
  ["dark", "Dark", Moon],
] as const;

export function ThemeSwitcher() {
  const theme = useTheme();
  return (
    <div className="seg-group fill" role="group" aria-label="Theme">
      {options.map(([value, name, Icon]) => (
        <button
          key={value}
          type="button"
          className={"seg" + (theme === value ? " active" : "")}
          aria-pressed={theme === value}
          onClick={() => setTheme(value)}
        >
          <Icon />
          {name}
        </button>
      ))}
    </div>
  );
}

export function ThemeToggle() {
  const dark = useDark();
  const name = dark ? "Use light theme" : "Use dark theme";
  return (
    <button
      type="button"
      className="btn btn-plain btn-icon theme-toggle"
      aria-label={name}
      title={name}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}
