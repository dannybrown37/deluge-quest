// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  CATEGORIES,
  FLOORS,
  type Category,
  collectRuns,
  failing,
  lostPoints,
  medianScores,
  parseArgs,
  parseReport,
  type Report,
  readScores,
  type Scores,
  serve,
} from "./lighthouse.ts";

const SCRIPT = join(import.meta.dirname, "lighthouse.ts");
const scores = (performance: number, accessibility = 100, bestPractices = 100): Scores => ({
  performance,
  accessibility,
  "best-practices": bestPractices,
});
const report = (perf: number | null, a11y: number | null = 1, bp: number | null = 1): Report => ({
  categories: {
    performance: { score: perf, auditRefs: [] },
    accessibility: { score: a11y, auditRefs: [] },
    "best-practices": { score: bp, auditRefs: [] },
  },
  audits: {},
});

describe("parseArgs", () => {
  test.each<[string, string[], Category[]]>([
    ["every category by default", ["dist"], [...CATEGORIES]],
    [
      "--gate narrows",
      ["dist", "--gate", "accessibility,best-practices"],
      ["accessibility", "best-practices"],
    ],
    ["--gate= form, before the folder", ["--gate=performance", "dist"], ["performance"]],
  ])("%s", (_name, argv, gate) => {
    expect(parseArgs(argv)).toEqual({ dir: "dist", gate });
  });

  test.each<[string, string[], RegExp]>([
    ["no folder", ["--gate", "performance"], /one folder/],
    ["two folders", ["a", "b"], /one folder/],
    ["a live site", ["https://tarn.dannybrown.dev"], /not a URL/],
    ["unknown category", ["dist", "--gate", "seo"], /seo/],
    ["empty gate", ["dist", "--gate="], /--gate/],
    ["a way to lower the floor", ["dist", "--floor", "50"], /--floor/],
  ])("refuses %s", (_name, argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message);
  });
});

describe("readScores", () => {
  test("turns 0-1 scores into whole points", () => {
    expect(readScores(report(0.57, 0.95, 1), [...CATEGORIES])).toEqual(scores(57, 95, 100));
  });

  test.each<[string, Report]>([
    ["runtime error", { ...report(1), runtimeError: { code: "NO_FCP" } }],
    ["no performance score", report(null)],
    ["no accessibility score", report(1, null)],
    ["no best practices score", report(1, 1, null)],
    ["no categories", { audits: {} }],
  ])("%s is not a usable run", (_name, r) => {
    expect(readScores(r, [...CATEGORIES])).toBeNull();
  });

  test("a missing score only matters if it is gated", () => {
    const gate: Category[] = ["accessibility", "best-practices"];
    expect(readScores(report(null), gate)).toEqual({ ...scores(0), performance: null });
    expect(readScores(report(null, null), gate)).toBeNull();
  });
});

test("medians are per category, so one odd run does not decide", () => {
  expect(medianScores([scores(60, 100, 96), scores(98, 90, 100), scores(97, 100, 92)])).toEqual(
    scores(97, 100, 96),
  );
});

test("no floor is lowered: only ever raise these numbers", () => {
  expect(FLOORS).toEqual(scores(98, 100, 96));
});

describe("failing", () => {
  test.each<[string, Scores, Category[], Category[]]>([
    ["all at the floor", { ...FLOORS }, [...CATEGORIES], []],
    ["one point under", { ...FLOORS, performance: FLOORS.performance - 1 }, [...CATEGORIES], ["performance"]],
    ["every category under", scores(10, 20, 30), [...CATEGORIES], [...CATEGORIES]],
    ["low but not gated", scores(40), ["accessibility", "best-practices"], []],
  ])("%s", (_name, median, gate, failed) => {
    expect(failing(median, gate)).toEqual(failed);
  });
});

describe("collectRuns", () => {
  const from = (reports: (Report | null)[]) => {
    const left = [...reports];
    return { measure: async () => left.shift() ?? null, left };
  };

  const performance = (runs: { scores: Scores }[]) => runs.map((r) => r.scores.performance);

  test("shows the warm-up but does not count it, then stops at three", async () => {
    const { measure, left } = from([0.71, 0.9, 0.95, 1, 0.1].map((p) => report(p)));
    const { warmUp, runs } = await collectRuns(measure, [...CATEGORIES]);
    expect(warmUp?.performance).toBe(71);
    expect(performance(runs)).toEqual([90, 95, 100]);
    expect(left).toHaveLength(1);
  });

  test("replaces an unusable run", async () => {
    const { measure } = from([null, null, report(0.9), report(null), report(0.95), report(1)]);
    const { warmUp, runs } = await collectRuns(measure, [...CATEGORIES]);
    expect(warmUp).toBeNull();
    expect(performance(runs)).toEqual([90, 95, 100]);
  });

  test("throws instead of passing on fewer than three", async () => {
    const { measure } = from([report(1), null, null, null, report(1), report(1), report(1)]);
    await expect(collectRuns(measure, [...CATEGORIES])).rejects.toThrow(/2 usable runs of 3/);
  });
});

test("a missing ungated score stays missing, never a pass", () => {
  const missing = { ...scores(0), performance: null };
  expect(medianScores([missing, missing, missing])).toEqual(missing);
  expect(failing(missing, [...CATEGORIES])).toEqual(["performance"]);
});

test.each<[string, string, Report | null]>([
  ["whole", JSON.stringify(report(1)), report(1)],
  ["cut off by the timeout", JSON.stringify(report(1)).slice(0, 40), null],
])("parseReport: %s", (_name, text, want) => {
  expect(parseReport(text)).toEqual(want);
});

test("lostPoints lists weighted audits that cost points, worst first", () => {
  const r: Report = {
    categories: {
      performance: {
        score: 0.8,
        auditRefs: [
          { id: "fcp", weight: 10 },
          { id: "lcp", weight: 25 },
          { id: "tbt", weight: 30 },
          { id: "hint", weight: 0 },
          { id: "skipped", weight: 5 },
        ],
      },
    },
    audits: {
      fcp: { title: "First paint", score: 0.5, displayValue: "3 s" },
      lcp: { title: "Largest paint", score: 0.2 },
      tbt: { title: "Blocking", score: 1 },
      hint: { title: "Hint", score: 0 },
      skipped: { title: "Not applicable", score: null },
    },
  };
  expect(lostPoints(r, "performance")).toEqual(["Largest paint", "First paint (3 s)"]);
});

describe("serve", () => {
  let root: string;
  let site: Awaited<ReturnType<typeof serve>>;
  const get = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status?: number; type?: string; encoding?: string; body: Buffer }>(
      (resolve, reject) => {
        const { hostname, port } = new URL(site.url);
        // node:http sends the path as written; fetch would tidy up the ../ first.
        request({ hostname, port, path, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              type: res.headers["content-type"],
              encoding: res.headers["content-encoding"],
              body: Buffer.concat(chunks),
            }),
          );
        })
          .on("error", reject)
          .end();
      },
    );

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "lighthouse-serve-"));
    mkdirSync(join(root, "site", "sub"), { recursive: true });
    writeFileSync(join(root, "secret.txt"), "secret");
    writeFileSync(join(root, "site", "index.html"), "<p>home</p>");
    writeFileSync(join(root, "site", "sub", "index.html"), "<p>sub</p>");
    writeFileSync(join(root, "site", "a b.js"), "1;");
    writeFileSync(join(root, "site", "x.wasm"), "wasm");
    site = await serve(join(root, "site"));
  });
  afterAll(() => {
    site.close();
    rmSync(root, { recursive: true });
  });

  test("listens on this machine only", () => {
    expect(new URL(site.url).hostname).toBe("127.0.0.1");
  });

  test.each<[string, string, string, string]>([
    ["index", "/", "text/html; charset=utf-8", "<p>home</p>"],
    ["folder index", "/sub/", "text/html; charset=utf-8", "<p>sub</p>"],
    ["query and escapes", "/a%20b.js?v=1", "text/javascript; charset=utf-8", "1;"],
    ["wasm", "/x.wasm", "application/wasm", "wasm"],
  ])("%s", async (_name, path, type, body) => {
    const res = await get(path);
    expect({ ...res, body: String(res.body) }).toMatchObject({ status: 200, type, body });
  });

  test("compresses text, as the live host does", async () => {
    const res = await get("/", { "accept-encoding": "gzip, br" });
    expect(res.encoding).toBe("gzip");
    expect(String(gunzipSync(res.body))).toBe("<p>home</p>");
  });

  test.each<[string, string, number]>([
    ["missing file", "/nope.js", 404],
    ["climbing out", "/../secret.txt", 404],
    ["climbing out, escaped", "/%2e%2e%2fsecret.txt", 404],
    ["bad escape", "/%zz", 404],
    ["NUL byte", "/a%00b", 404],
  ])("%s", async (_name, path, status) => {
    const res = await get(path);
    expect(res.status).toBe(status);
    expect(String(res.body)).not.toContain("secret");
  });
});

describe("command line", () => {
  test("--version works with no config", () => {
    const out = execFileSync(process.execPath, [SCRIPT, "--version"], {
      cwd: tmpdir(),
      encoding: "utf8",
    });
    expect(out).toMatch(/^\d+\.\d+\.\d+ \(lighthouse@\d+\.\d+\.\d+\)\n$/);
  });

  test("still runs when reached through a symlink", () => {
    const dir = mkdtempSync(join(tmpdir(), "lighthouse-link-"));
    const link = join(dir, "lighthouse.ts");
    symlinkSync(SCRIPT, link);
    const r = spawnSync(process.execPath, [link], { encoding: "utf8" });
    rmSync(dir, { recursive: true });
    expect(r.status).toBe(2);
  });

  test.each<[string, string[], RegExp]>([
    ["no arguments prints help", [], /Usage:/],
    ["a folder with no page", [tmpdir()], /no index\.html/],
  ])("%s and fails", (_name, args, message) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(message);
  });
});
