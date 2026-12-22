// Lighthouse floor for a built static site: serves the folder on this machine, takes the median of
// 3 mobile runs after one warm-up, exits 1 if a gated category is under its floor in FLOORS.
// Node built-ins only, so another static site can copy this file and .github/workflows/lighthouse.yml.
// LIGHTHOUSE, RUNS and the flags match lighthouse() in dannybrown37/gather.py: change both together.
import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const VERSION = "1.1.0";
const LIGHTHOUSE = "lighthouse@13.8.0";
const RUNS = 3;
const MAX_TRIES = 5;
const RUN_TIMEOUT_MS = 240_000;

export const CATEGORIES = ["performance", "accessibility", "best-practices"] as const;
export type Category = (typeof CATEGORIES)[number];
export type Scores = Record<Category, number | null>;
/** What the site reliably reaches. Raise them as it gets better; never lower one. */
export const FLOORS: Record<Category, number> = {
  performance: 98,
  accessibility: 100,
  "best-practices": 96,
};
export type Report = {
  runtimeError?: { code: string };
  categories?: Partial<
    Record<Category, { score: number | null; auditRefs: { id: string; weight: number }[] }>
  >;
  audits: Record<string, { title: string; score: number | null; displayValue?: string }>;
};
type Run = { scores: Scores; report: Report };
type Result = { warmUp: Scores | null; runs: Run[] };

const HELP = `Usage: node scripts/lighthouse.ts <folder> [--gate <categories>]

Fails if the built site in <folder> scores under ${CATEGORIES.map((c) => `${FLOORS[c]} in ${c}`).join(", ")}
(median of ${RUNS} mobile runs, after one warm-up run that is shown but not counted).

  --gate      comma list of categories that can fail the run (default: ${CATEGORIES.join(",")});
              the others are still measured and shown
  --version   print the version

Example: node scripts/lighthouse.ts dist --gate accessibility,best-practices`;

export function parseArgs(argv: string[]): { dir: string; gate: Category[] } {
  const dirs: string[] = [];
  let gate: Category[] = [...CATEGORIES];
  const args = argv.flatMap((a) =>
    a.startsWith("--gate=") ? ["--gate", a.slice("--gate=".length)] : [a],
  );
  while (args.length) {
    const arg = args.shift() ?? "";
    if (arg === "--gate") gate = parseGate(args.shift() ?? "");
    else if (arg.startsWith("-")) throw new TypeError(`unknown option ${arg}`);
    else dirs.push(arg);
  }
  if (dirs.length !== 1) throw new TypeError("give one folder to measure");
  if (/^https?:/i.test(dirs[0])) throw new TypeError("give a built folder, not a URL");
  return { dir: dirs[0], gate };
}

function parseGate(list: string): Category[] {
  return list.split(",").map((name) => {
    const category = CATEGORIES.find((c) => c === name.trim());
    if (!category) throw new TypeError(`--gate: "${name}" is not one of ${CATEGORIES.join(", ")}`);
    return category;
  });
}

export function readScores(report: Report, gate: Category[]): Scores | null {
  if (report.runtimeError) return null;
  const points = (c: Category): number | null => {
    const score = report.categories?.[c]?.score ?? null;
    return score === null ? null : Math.round(score * 100);
  };
  if (gate.some((c) => points(c) === null)) return null;
  return Object.fromEntries(CATEGORIES.map((c) => [c, points(c)])) as Scores;
}

export function medianScores(runs: Scores[]): Scores {
  const middle = (c: Category): number | null => {
    const points = runs.map((r) => r[c]).filter((p) => p !== null);
    return points.sort((a, b) => a - b)[Math.floor(points.length / 2)] ?? null;
  };
  return Object.fromEntries(CATEGORIES.map((c) => [c, middle(c)])) as Scores;
}

export function failing(median: Scores, gate: Category[]): Category[] {
  return gate.filter((c) => (median[c] ?? 0) < FLOORS[c]);
}

/**
 * The first run on a fresh CI runner scored 71-90 for performance, the rest 92-100 (10 runners, 90
 * runs): Chrome is still loading from a cold disk. Each run has a new profile, so a warm-up can't
 * help the page itself.
 */
export async function collectRuns(
  measure: () => Promise<Report | null>,
  gate: Category[],
): Promise<Result> {
  const first = await measure();
  const warmUp = first && readScores(first, gate);
  const runs: Run[] = [];
  for (let i = 0; i < MAX_TRIES && runs.length < RUNS; i++) {
    const report = await measure();
    const scores = report && readScores(report, gate);
    if (scores) runs.push({ scores, report });
  }
  if (runs.length < RUNS)
    throw new Error(`only ${runs.length} usable runs of ${RUNS} in ${MAX_TRIES} tries`);
  return { warmUp, runs };
}

export function lostPoints(report: Report, category: Category): string[] {
  return (report.categories?.[category]?.auditRefs ?? [])
    .map(({ id, weight }) => ({ audit: report.audits[id], weight }))
    .map(({ audit, weight }) => ({ audit, lost: weight * (1 - (audit?.score ?? 1)) }))
    .filter(({ lost }) => lost > 0)
    .sort((a, b) => b.lost - a.lost)
    .map(({ audit }) => audit.title + (audit.displayValue ? ` (${audit.displayValue})` : ""));
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};
const COMPRESSED = /^(text\/|image\/svg|application\/(json|manifest|xml|wasm))/;

function findFile(root: string, url: string): string | null {
  try {
    const path = resolve(root, `.${decodeURIComponent(url.split("?")[0])}`);
    if (path !== root && !path.startsWith(root + sep)) return null;
    const file = statSync(path).isDirectory() ? join(path, "index.html") : path;
    return existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/** Static hosts compress text; a server that doesn't would cost points the live site never loses. */
export async function serve(dir: string): Promise<{ url: string; close: () => void }> {
  const root = resolve(dir);
  const server = createServer((req, res) => {
    const file = findFile(root, req.url ?? "/");
    if (!file) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
      return;
    }
    const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
    const gzip = COMPRESSED.test(type) && /\bgzip\b/.test(String(req.headers["accept-encoding"]));
    const body = readFileSync(file);
    res
      .writeHead(200, { "Content-Type": type, ...(gzip ? { "Content-Encoding": "gzip" } : {}) })
      .end(gzip ? gzipSync(body) : body);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail).listen(0, "127.0.0.1", done);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

function chromePath(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return (process.env.PATH ?? "")
    .split(delimiter)
    .map((d) => join(d, "google-chrome"))
    .find((p) => existsSync(p));
}

export function parseReport(text: string): Report | null {
  try {
    return JSON.parse(text) as Report;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

async function runLighthouse(url: string): Promise<Report | null> {
  // Under WSL chrome-launcher makes its profile folders in the cwd; keep them in tmp.
  const tmp = mkdtempSync(join(tmpdir(), "lighthouse-"));
  const out = join(tmp, "report.json");
  const chrome = chromePath();
  try {
    await promisify(execFile)(
      "npx",
      [
        "-y",
        LIGHTHOUSE,
        url,
        `--only-categories=${CATEGORIES.join(",")}`,
        "--output=json",
        `--output-path=${out}`,
        "--quiet",
        "--chrome-flags=--headless=new --no-sandbox",
      ],
      {
        cwd: tmp,
        env: { ...process.env, ...(chrome ? { CHROME_PATH: chrome } : {}) },
        timeout: RUN_TIMEOUT_MS,
        // chrome-launcher closes its Chrome on SIGINT, not on the default SIGTERM.
        killSignal: "SIGINT",
      },
    ).catch((err: unknown) => {
      console.error(`lighthouse: ${err instanceof Error ? err.message.trim() : String(err)}`);
    });
    return existsSync(out) ? parseReport(readFileSync(out, "utf8")) : null;
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    } catch (err) {
      console.error(`lighthouse: could not remove ${tmp}: ${String(err)}`);
    }
  }
}

function table({ warmUp, runs }: Result, median: Scores, gate: Category[]): string {
  const rows = CATEGORIES.map((c) => {
    const state = !gate.includes(c) ? "not gated" : failing(median, [c]).length ? "FAIL" : "pass";
    return `| ${c} | ${warmUp?.[c] ?? "-"} | ${runs.map((r) => r.scores[c] ?? "-").join(", ")} | ${median[c] ?? "-"} | ${FLOORS[c]} | ${state} |`;
  });
  return [
    `| Lighthouse (mobile) | warm-up (not counted) | runs | median | floor | |`,
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

async function main(argv: string[]): Promise<number> {
  if (argv.includes("--version")) {
    console.log(`${VERSION} (${LIGHTHOUSE})`);
    return 0;
  }
  if (argv.includes("--help")) {
    console.log(HELP);
    return 0;
  }
  if (!argv.length) {
    console.error(HELP);
    return 2;
  }
  const { dir, gate } = parseArgs(argv);
  if (!existsSync(join(dir, "index.html"))) throw new TypeError(`no index.html in ${dir}`);

  const site = await serve(dir);
  try {
    const result = await collectRuns(() => runLighthouse(site.url), gate);
    const { runs } = result;
    const median = medianScores(runs.map((r) => r.scores));
    const failed = failing(median, gate);
    const lines = [table(result, median, gate)];
    for (const c of failed) {
      const worst = runs.reduce((a, b) => ((b.scores[c] ?? 0) < (a.scores[c] ?? 0) ? b : a));
      lines.push("", `${c} is under ${FLOORS[c]}. Points lost in the worst run:`, "");
      lines.push(...lostPoints(worst.report, c).map((l) => `- ${l}`));
    }
    console.log(lines.join("\n"));
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
    return failed.length ? 1 : 0;
  } finally {
    site.close();
  }
}

// A symlinked path must not skip main(): that would exit 0 with nothing measured.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`lighthouse: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 2;
    },
  );
}
