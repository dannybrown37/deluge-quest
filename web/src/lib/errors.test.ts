import { describe, expect, test } from "vitest";
import { errorMessage, isAbortError } from "./errors";

describe("errorMessage", () => {
  test.each<[string, unknown, string]>([
    ["an Error", new Error("boom"), "boom"],
    ["a DOMException", new DOMException("denied", "NotAllowedError"), "denied"],
    ["a plain object with a message", { message: "boom" }, "boom"],
    ["an Error with no message", new Error(""), "fallback"],
    ["a non-string message", { message: 42 }, "fallback"],
    ["a string", "boom", "fallback"],
    ["null", null, "fallback"],
    ["undefined", undefined, "fallback"],
  ])("%s", (_label: string, thrown: unknown, expected: string) => {
    expect(errorMessage(thrown, "fallback")).toBe(expected);
  });
});

describe("isAbortError", () => {
  test.each<[string, unknown, boolean]>([
    ["a cancelled picker", new DOMException("", "AbortError"), true],
    ["a plain object named AbortError", { name: "AbortError" }, true],
    ["another error", new Error("boom"), false],
    ["null", null, false],
  ])("%s", (_label: string, thrown: unknown, expected: boolean) => {
    expect(isAbortError(thrown)).toBe(expected);
  });
});
