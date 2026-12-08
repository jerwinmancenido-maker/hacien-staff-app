/**
 * Render-parity harness (Settings plan §8 PR 1; the parity rule §8).
 *
 * Two extractions from static markup, used to prove a spec-rendered
 * surface posts and shows what the conventional surface does:
 *
 * - extractFormFields: the FormData view of a rendered form — every
 *   named control in document order, as name → posted values. A
 *   checkbox posts only when checked (the settings pattern pairs it
 *   with a hidden "false" input, which posts instead); a select posts
 *   its selected (or first) option; a textarea posts its text.
 * - extractText: the visible text, tags stripped and whitespace
 *   collapsed — the "same words on the page" check for list surfaces.
 *
 * The harness is deliberately markup-shape-agnostic: it reads what a
 * browser would submit and what a person would read, not class names.
 *
 * KNOWN BLIND SPOTS (named for the card PRs that cite parity as proof;
 * each card PR that leans on a blind spot must check it directly):
 * - Input types are not compared (text vs number vs hidden with the
 *   same name/value passes) — browser validation and keyboards differ.
 * - A select's full option list (values, labels, order, disabled
 *   options) is not compared; only the posted (selected) value is.
 * - File inputs are skipped entirely (accept, presence, current-file
 *   labels unchecked).
 * - extractText cannot see href targets, element semantics, label
 *   association (htmlFor/id), heading levels or aria attributes, and
 *   it counts text inside closed <details>/hidden elements.
 * - Validation attributes (required, min/max, step, pattern,
 *   maxlength, inputMode, placeholder, textarea rows) are uncompared.
 * - Cross-field document order is grouped away (per-name order only).
 * What IS FormData-faithful: disabled controls never post (excluded
 * below — read-only controls DO post, the LinkedGroupToggle payload
 * rule depends on that distinction), and checkboxes post only when
 * checked.
 */

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function attr(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(tag) ?? new RegExp(`\\b${name}=([^\\s>]+)`).exec(tag);
  return match ? decodeEntities(match[1]!) : undefined;
}

export function extractFormFields(html: string): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  const post = (name: string, value: string) => {
    const existing = fields.get(name) ?? [];
    existing.push(value);
    fields.set(name, existing);
  };

  const tokenRe =
    /<input\b[^>]*>|<select\b[^>]*>[\s\S]*?<\/select>|<textarea\b[^>]*>[\s\S]*?<\/textarea>/g;
  for (const match of html.matchAll(tokenRe)) {
    const token = match[0];
    // A disabled control never reaches FormData, whatever its type.
    const openTag = token.startsWith("<input") ? token : token.slice(0, token.indexOf(">") + 1);
    if (/\bdisabled\b/.test(openTag)) continue;
    if (token.startsWith("<input")) {
      const name = attr(token, "name");
      if (!name) continue;
      const type = attr(token, "type") ?? "text";
      if (type === "checkbox" || type === "radio") {
        if (/\bchecked\b/.test(token)) post(name, attr(token, "value") ?? "on");
        continue;
      }
      if (type === "submit" || type === "button" || type === "file") continue;
      post(name, attr(token, "value") ?? "");
    } else if (token.startsWith("<select")) {
      const openTag = token.slice(0, token.indexOf(">") + 1);
      const name = attr(openTag, "name");
      if (!name) continue;
      const options = [...token.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/g)];
      if (options.length === 0) {
        post(name, "");
        continue;
      }
      const chosen = options.find((o) => /\bselected\b/.test(o[1]!)) ?? options[0]!;
      const value = attr(`<option${chosen[1]}>`, "value") ?? decodeEntities(chosen[2]!.replace(/<[^>]*>/g, "")).trim();
      post(name, value);
    } else if (token.startsWith("<textarea")) {
      const openTag = token.slice(0, token.indexOf(">") + 1);
      const name = attr(openTag, "name");
      if (!name) continue;
      const inner = token.slice(token.indexOf(">") + 1, token.lastIndexOf("</textarea>"));
      post(name, decodeEntities(inner));
    }
  }
  return fields;
}

export function extractText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/g, " ")
      .replace(/<style\b[\s\S]*?<\/style>/g, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}
