import { afterEach, describe, expect, it, vi } from "vitest";
import { type DeckSizes, deckScale, fitDeck } from "./deckFit";

const phone: DeckSizes = {
  wrapperWidth: 405,
  deckHeight: 800,
  top: 90,
  viewportHeight: 823,
};

function size(el: Element, sizes: Record<string, number>) {
  for (const [key, value] of Object.entries(sizes))
    Object.defineProperty(el, key, { value, configurable: true });
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("deckScale", () => {
  it.each<{ name: string; sizes: Partial<DeckSizes>; expected: number }>([
    { name: "phone: fits the width", sizes: {}, expected: 0.45 },
    {
      name: "wide and tall: full size",
      sizes: { wrapperWidth: 1200, viewportHeight: 1200 },
      expected: 1,
    },
    {
      name: "wide and short: fits the height",
      sizes: { wrapperWidth: 1200, viewportHeight: 700 },
      expected: 0.7,
    },
    {
      name: "very short: stops at the touch-target minimum",
      sizes: { wrapperWidth: 1200, viewportHeight: 400 },
      expected: 0.55,
    },
    {
      name: "almost no room: ignores the height",
      sizes: { wrapperWidth: 1200, viewportHeight: 300 },
      expected: 1,
    },
    {
      name: "height not measured yet: uses the width",
      sizes: { deckHeight: 0, wrapperWidth: 450 },
      expected: 0.5,
    },
  ])("$name", ({ sizes, expected }) => {
    expect(deckScale({ ...phone, ...sizes })).toBeCloseTo(expected);
  });
});

describe("fitDeck", () => {
  it("scales and centres the server-rendered deck", () => {
    document.body.innerHTML =
      '<div class="deluge-scaler"><div class="deluge-housing"></div></div>';
    const scaler = document.querySelector<HTMLElement>(".deluge-scaler")!;
    const deck = document.querySelector<HTMLElement>(".deluge-housing")!;
    size(scaler, { clientWidth: 1000 });
    size(deck, { clientHeight: 600, offsetWidth: 900 });
    vi.stubGlobal("innerHeight", 350);

    fitDeck(deckScale);

    expect(scaler.style.height).toBe("330px");
    expect(deck.style.transform).toBe("scale(0.55)");
    expect(deck.style.left).toBe("252.5px");
  });

  it("does nothing on a page without the deck", () => {
    expect(() => fitDeck(deckScale)).not.toThrow();
  });
});
