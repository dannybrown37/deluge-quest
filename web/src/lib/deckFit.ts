export interface DeckSizes {
  wrapperWidth: number;
  deckHeight: number;
  top: number;
  viewportHeight: number;
}

/**
 * Scales the 900px-wide Deluge to its wrapper and the window. DelugeDeck.astro also inlines this
 * function's source into the page so the first paint is already scaled, so it must not use
 * anything outside its own body.
 */
export function deckScale({
  wrapperWidth,
  deckHeight,
  top,
  viewportHeight,
}: DeckSizes): number {
  const designWidth = 900;
  // Pads sit ~44.7px apart in the 900px design; below this scale they drop under 24px.
  const minScale = 0.55;
  const footerReserve = 50;
  const available = viewportHeight - top - footerReserve;
  const byHeight =
    deckHeight > 0 && available > 200
      ? Math.max(minScale, available / deckHeight)
      : 1;
  return Math.min(1, wrapperWidth / designWidth, byHeight);
}

/** Runs inline while the page is parsed, before the Svelte island loads. Self-contained, as above. */
export function fitDeck(scale: typeof deckScale): void {
  const scaler = document.querySelector<HTMLElement>(".deluge-scaler");
  const deck = scaler?.querySelector<HTMLElement>(".deluge-housing");
  if (!scaler || !deck) return;
  const wrapperWidth = scaler.clientWidth;
  const deckHeight = deck.clientHeight;
  const s = scale({
    wrapperWidth,
    deckHeight,
    top: scaler.getBoundingClientRect().top + window.scrollY,
    viewportHeight: window.innerHeight,
  });
  scaler.style.height = `${deckHeight * s}px`;
  deck.style.transform = `scale(${s})`;
  deck.style.left = `${(wrapperWidth - deck.offsetWidth * s) / 2}px`;
}
