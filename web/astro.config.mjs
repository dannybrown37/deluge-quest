// @ts-check

import sitemap from "@astrojs/sitemap";

import svelte from "@astrojs/svelte";
import { defineConfig } from "astro/config";

/**
 * @typedef {{ type: string; tagName?: string; properties?: Record<string, any>; children?: HastNode[] }} HastNode
 */

/** Markdown has no syntax for link targets, so open off-site links in a new tab here instead. */
function rehypeExternalLinks() {
  /** @param {HastNode} node */
  const visit = (node) => {
    if (node.type === "element" && node.tagName === "a" && node.properties) {
      const href = node.properties.href ?? "";
      if (/^https?:\/\//.test(href)) {
        node.properties.target = "_blank";
        node.properties.rel = "noopener";
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  return visit;
}

// https://astro.build/config
export default defineConfig({
  site: "https://deluge.quest",
  integrations: [svelte(), sitemap()],
  markdown: {
    // Shiki's default theme has comments at 3:1 contrast.
    shikiConfig: { theme: "github-dark-default" },
    rehypePlugins: [rehypeExternalLinks],
  },
});
