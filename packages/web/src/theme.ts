import { useEffect, useState } from "react";

export type ThemeChoice = "system" | "light" | "dark";

/** Also read by the inline script in index.html, which applies the theme before first paint. */
const STORAGE_KEY = "mivra-theme";
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");
/** --background in styles.css as hex, for the phone's status bar and browser chrome (theme-color in index.html). */
const THEME_COLOR = { light: "#f8f5ef", dark: "#110e0b" };

export function loadThemeChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system"; // Storage can be blocked; the theme just isn't remembered.
  }
}

export function applyTheme(choice: ThemeChoice) {
  const dark = choice === "dark" || (choice === "system" && darkQuery().matches);
  document.documentElement.classList.toggle("dark", dark);
  // A theme picked in the app can differ from the OS one, so both tags (one per OS scheme) follow it.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute("content", dark ? THEME_COLOR.dark : THEME_COLOR.light);
}

/** The learner's theme choice: follows the OS until they pick Light or Dark, and is saved locally. */
export function useTheme() {
  const [choice, setChoice] = useState(loadThemeChoice);

  useEffect(() => {
    applyTheme(choice);
    try {
      if (choice === "system") localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, choice);
    } catch {
      // See loadThemeChoice.
    }
    if (choice !== "system") return;
    const query = darkQuery();
    const onChange = () => applyTheme("system");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [choice]);

  return [choice, setChoice] as const;
}
