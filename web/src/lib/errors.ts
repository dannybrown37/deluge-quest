export function errorMessage(thrown: unknown, fallback: string): string {
  if (typeof thrown !== "object" || thrown === null) return fallback;
  if (!("message" in thrown) || typeof thrown.message !== "string")
    return fallback;
  return thrown.message || fallback;
}

/** The user closed a file or folder picker without choosing. */
export function isAbortError(thrown: unknown): boolean {
  return (
    typeof thrown === "object" &&
    thrown !== null &&
    "name" in thrown &&
    thrown.name === "AbortError"
  );
}
