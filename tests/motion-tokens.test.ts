import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Step 5 task 7.1 (finding 1658): every `animation:` shorthand in
 * globals.css takes its duration (and delay) from the --motion-* tokens,
 * never a literal. Values are preserved exactly — the tokens below hold
 * the same numbers the literals used (0.5s = 500ms, 0.7s = 700ms,
 * 1.2s = 1200ms, 1.6s = 1600ms, 0.3s delay = 300ms) — so nothing on
 * screen changes; the win is that one token edit retunes everything.
 *
 * Scope note: this pins the `animation:` SHORTHAND only. Durations do
 * not live anywhere else in a shorthand's place: the one literal
 * `animation-duration: 0.01ms !important` longhand is the data-motion
 * reduce kill-switch (its whole point is near-zero regardless of token
 * values) and is pinned as intentionally NOT tokenised below.
 * Timing values inside @keyframes blocks are keyframe offsets /
 * properties, not animation durations, and are out of scope.
 *
 * F-A discipline: comments are stripped before asserting, so a literal
 * mentioned in a comment can neither fail nor pass a check.
 */

const css = readFileSync("src/app/globals.css", "utf8");
const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");

function animationShorthands(source: string): string[] {
  return [...source.matchAll(/animation\s*:\s*([^;]+);/g)].map((m) => m[1]!.trim());
}

const TIME_LITERAL = /\d+(?:\.\d+)?(?:ms|s)\b/;

describe("globals.css motion tokens (finding 1658)", () => {
  it("defines the motion tokens at the exact preserved values", () => {
    for (const token of [
      "--motion-fast: 100ms;",
      "--motion-base: 180ms;",
      "--motion-slow: 250ms;",
      "--motion-ease: ease-out;",
      "--motion-draw: 500ms;",
      "--motion-spin: 700ms;",
      "--motion-flash: 1200ms;",
      "--motion-pulse: 1600ms;",
      "--motion-delay: 300ms;",
    ]) {
      expect(stripped).toContain(token);
    }
  });

  it("has no literal duration or delay in any animation: shorthand", () => {
    const shorthands = animationShorthands(stripped);
    expect(shorthands.length).toBeGreaterThan(0);
    for (const decl of shorthands) {
      expect(decl, `literal time in "animation: ${decl}"`).not.toMatch(TIME_LITERAL);
    }
  });

  it("routes the four finding-1658 animations through their tokens", () => {
    expect(stripped).toContain("animation: won-draw var(--motion-draw) var(--motion-ease) forwards;");
    expect(stripped).toContain("animation: btn-spin var(--motion-spin) linear infinite;");
    expect(stripped).toContain("animation: field-flash var(--motion-flash) var(--motion-ease);");
    expect(stripped).toContain(
      "animation: skel-pulse var(--motion-pulse) ease-in-out var(--motion-delay) infinite;",
    );
  });

  it("routes the skeleton fade-in delay through the token", () => {
    expect(stripped).toContain(
      "animation: skel-show var(--motion-fast) var(--motion-ease) var(--motion-delay) forwards;",
    );
  });

  it("keeps the reduce-motion kill-switch literal and untouched", () => {
    expect(stripped).toContain("animation-duration: 0.01ms !important;");
    expect(stripped).toContain('html[data-motion="reduce"]');
  });
});
