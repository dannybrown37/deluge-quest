import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "global.css"), "utf8");

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in global.css`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/g)].map((m) => [
      m[1],
      m[2],
    ]),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

const TEXT = [
  "text",
  "text-secondary",
  "accent-text",
  "teal",
  "danger",
  "info",
  "violet",
];
const PAIRS = [
  ...TEXT.flatMap((fg) =>
    ["ground", "surface", "code-bg"].map((bg) => [fg, bg]),
  ),
  ["on-accent", "accent"],
  ["on-accent", "accent-hover"],
  ["ground", "teal"],
  ["ground", "danger"],
];

describe.each([
  ["light", ":root"],
  ["system dark", ':root:not([data-theme="light"])'],
  ["chosen dark", ':root[data-theme="dark"]'],
])("%s theme", (_name, selector) => {
  const theme = tokens(selector);

  it.each(PAIRS)("--%s on --%s reaches WCAG AA (4.5:1)", (fg, bg) => {
    expect(contrast(theme[fg], theme[bg])).toBeGreaterThanOrEqual(4.5);
  });
});
