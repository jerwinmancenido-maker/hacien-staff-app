/**
 * The MoneyField's in-edit formatter (Settings plan §5 #18 + §9.5;
 * PR 8 lands it). While a person types, the visible text regroups —
 * thousands separators appear as the digits grow — and the caret stays
 * after the same digit it was after before the reformat. This module
 * is the pure planner behind that behaviour: given the text before
 * the edit, the text the browser now shows, the caret position in it
 * and the edit's inputType, it returns the reformatted text and the
 * caret position to restore — or null when the edit is not ours to
 * reformat.
 *
 * The planner works on the DIGIT STREAM (the digits and the one
 * decimal point), never on Money.parse: grouping is display-only, and
 * the posted value still comes from Money.tryParse of the visible
 * text (the component's settled rule). Two settled rules bound it:
 *
 * - A PASTE (or drop) bypasses the planner entirely (null): a
 *   mis-grouped paste is a typo Money.parse refuses at blur/submit,
 *   never something to silently reinterpret digit-by-digit here.
 *   The same holds for every non-typing input (replacement text,
 *   undo/redo, composition inserts): only insertText and the two
 *   delete directions are ever regrouped.
 * - The text BEFORE the edit must be exactly the canonical
 *   formatting of its own digit stream. After a declined paste the
 *   field can hold a string Money.parse refuses ("12,34", or
 *   "100.5,5" with a comma in the fraction); regrouping the next
 *   keystroke from it would launder that refused text into a
 *   different, postable amount (and the separator-deletion branch
 *   would spend a digit the user never touched). The planner
 *   declines instead — the settled PR 1 refuse/revert path owns the
 *   field until the user clears it or corrects it with their own
 *   edits.
 * - Text holding anything but digits, grouping commas and at most one
 *   dot (letters, a sign, a second dot) is not money-shaped: null, and
 *   the component keeps its PR 1 path — show as typed, flag invalid,
 *   revert on blur.
 *
 * Separator deletion: backspacing when the caret sits just after a
 * comma deletes the comma in the browser, which would strand the
 * caret with the number unchanged — a dead keystroke. The planner
 * instead removes the digit BEFORE the comma (backspace) or AFTER it
 * (forward delete), which is what money inputs do and what a person
 * means by the gesture. The caret follows the gesture: backspace
 * pulls it back over the spent digit; forward delete keeps it after
 * the same number of significant digits it was after before the
 * gesture (PR-H: significant-digit preservation, replacing the
 * earlier text-index rule for this branch).
 */

export type MoneyEditPlan = { text: string; caret: number };

type Stream = { int: string; dot: boolean; frac: string };

/**
 * Digits + at most one dot are significant; commas are grouping only
 * and can only appear in the integer part — a comma in the fraction
 * makes the text not money-shaped at all (null), never something to
 * strip away: "100.5,5" must not be read as "100.55".
 */
function streamOf(text: string): Stream | null {
  const parts = text.split(".");
  if (parts.length > 2) return null;
  const [intRaw = "", fracRaw = ""] = parts;
  if (!/^[\d,]*$/.test(intRaw) || !/^\d*$/.test(fracRaw)) return null;
  return {
    int: intRaw.replace(/,/g, ""),
    dot: parts.length === 2,
    frac: fracRaw,
  };
}

/** streamOf with commas tolerated (and stripped) in the fraction. */
function streamOfLoose(text: string): Stream | null {
  const parts = text.split(".");
  if (parts.length > 2) return null;
  const [intRaw = "", fracRaw = ""] = parts;
  if (!/^[\d,]*$/.test(intRaw) || !/^[\d,]*$/.test(fracRaw)) return null;
  return {
    int: intRaw.replace(/,/g, ""),
    dot: parts.length === 2,
    frac: fracRaw.replace(/,/g, ""),
  };
}

function groupInt(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatStream(s: Stream): string {
  return groupInt(s.int) + (s.dot ? `.${s.frac}` : "");
}

/**
 * True when `text` is EXACTLY this module's canonical formatting of
 * its own digit stream — the only shape the planner ever produces
 * and the shape Money.format produces. Anything else standing in the
 * field (a declined paste like "12,34" or "100.5,5", a stray leading
 * or trailing comma, a preserved legacy string) is not the planner's
 * to edit: one regrouping keystroke on it could silently change the
 * amount it is read as.
 */
function isCanonicallyGrouped(text: string): boolean {
  const stream = streamOf(text);
  return stream !== null && formatStream(stream) === text;
}

/** Significant characters (digits + the dot) in `text`. */
function significantCount(text: string): number {
  let n = 0;
  for (const ch of text) if (ch === "." || (ch >= "0" && ch <= "9")) n++;
  return n;
}

/** Caret index in `formatted` sitting after exactly `sig` significant chars. */
function caretAfter(formatted: string, sig: number): number {
  if (sig <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    const ch = formatted[i]!;
    if (ch === "." || (ch >= "0" && ch <= "9")) {
      seen++;
      if (seen === sig) return i + 1;
    }
  }
  return formatted.length;
}

export function planMoneyEdit(
  prev: string,
  next: string,
  caret: number,
  inputType: string,
): MoneyEditPlan | null {
  if (
    inputType !== "insertText" &&
    inputType !== "deleteContentBackward" &&
    inputType !== "deleteContentForward"
  ) {
    return null;
  }
  if (!isCanonicallyGrouped(prev)) return null;
  let nextStream = streamOf(next);
  if (!nextStream) {
    // The one not-money-shaped proposal that is still safe: a comma
    // typed into the fraction, when the digit stream is IDENTICAL to
    // the canonical previous text's — the keystroke was a comma and
    // nothing else, a no-op like a comma typed in the integer part.
    // A comma arriving any other way (standing in a refused string,
    // or changing the digits) declines with the rest.
    const loose = streamOfLoose(next);
    const prevStream = streamOf(prev);
    if (
      loose &&
      prevStream &&
      loose.int === prevStream.int &&
      loose.dot === prevStream.dot &&
      loose.frac === prevStream.frac
    ) {
      nextStream = loose;
    } else {
      return null;
    }
  }

  const sigBefore = significantCount(next.slice(0, Math.max(0, caret)));
  let stream = nextStream;
  let sig = sigBefore;

  // A one-character deletion that removed ONLY a comma (the digit
  // stream is unchanged) is a separator deletion: spend the keystroke
  // on the neighbouring digit instead.
  const isDelete = inputType === "deleteContentBackward" || inputType === "deleteContentForward";
  if (isDelete && prev.length === next.length + 1) {
    const prevStream = streamOf(prev);
    const removed = prev.slice(0, caret) + prev.slice(caret + 1) === next ? prev[caret] : undefined;
    if (
      prevStream &&
      removed === "," &&
      prevStream.int === nextStream.int &&
      prevStream.frac === nextStream.frac &&
      prevStream.dot === nextStream.dot
    ) {
      // The comma sat between integer digits (grouping only exists
      // there), so the neighbouring digit is located by counting the
      // integer digits before the caret in the post-edit text.
      const beforeCaret = next.slice(0, Math.max(0, caret));
      const intDigitsBeforeCaret = (beforeCaret.split(".")[0] ?? "").replace(/,/g, "").length;
      if (inputType === "deleteContentBackward" && intDigitsBeforeCaret > 0) {
        const at = intDigitsBeforeCaret - 1;
        stream = { ...nextStream, int: nextStream.int.slice(0, at) + nextStream.int.slice(at + 1) };
        sig = sigBefore - 1;
      } else if (inputType === "deleteContentForward" && intDigitsBeforeCaret < nextStream.int.length) {
        const at = intDigitsBeforeCaret;
        stream = { ...nextStream, int: nextStream.int.slice(0, at) + nextStream.int.slice(at + 1) };
        // PR-H rule reversal: the caret follows significant-digit
        // preservation. The spent digit sat at/after the caret, so
        // sig stays sigBefore, and caretAfter below places the caret
        // after that many significant digits in the regrouped text.
        // (This branch previously pinned the caret to its text
        // index, in front of the digit sliding into the spent
        // digit's place.)
      }
    }
  }

  const text = formatStream(stream);
  return { text, caret: caretAfter(text, sig) };
}
