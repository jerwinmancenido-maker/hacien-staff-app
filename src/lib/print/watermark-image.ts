/**
 * DRAFT / VOID print watermark as an inline SVG image (Step 5 task 5.4,
 * findings 51 + 214).
 *
 * The watermark used to be a real DOM text node (.pp-watermark in
 * ProfessionalPrintDocument). That put the word into the produced PDF's
 * text layer (51) and, as a positioned element painting over
 * non-positioned content, laid the rotated word across the document's
 * operative text (214). Rendering the stamp as image content fixes the
 * first leg — an <img> always prints (CSS backgrounds can be dropped by
 * a print dialog) — and the .pp-watermark rule paints it behind the page
 * content, fixing the second.
 *
 * The word is drawn as vector PATHS, not an SVG <text> element:
 * Chromium's print-to-PDF preserves <text> (even inside an <img>) as
 * real PDF text, which would keep finding 51 alive — proven on this
 * task's before/after renders. Path data has no text to preserve.
 *
 * Glyph paths were generated from Liberation Sans Bold
 * (metric-compatible with Arial Bold) at font-size 118 with 12-unit
 * letter spacing, word centred on (340, 170) in a 680x340 viewBox —
 * the old stamp's treatment: bold, pale red rgba(185, 28, 28, 0.1),
 * rotated -28 degrees (the rotation is the SVG transform below).
 */
const WATERMARK_PATHS: Record<"DRAFT" | "VOID", string> = {
  DRAFT:
    "M193.0 169.4Q193.0 182.0 188.1 191.3Q183.2 200.7 174.2 205.6Q165.2 210.6 153.5 210.6H120.7V129.4H150.1Q170.6 129.4 181.8 139.8Q193.0 150.1 193.0 169.4ZM175.9 169.4Q175.9 156.3 169.1 149.4Q162.3 142.5 149.7 142.5H137.7V197.5H152.1Q163.0 197.5 169.5 189.9Q175.9 182.4 175.9 169.4Z M273.7 210.6 254.8 179.8H234.9V210.6H217.9V129.4H258.5Q273.0 129.4 280.9 135.7Q288.8 141.9 288.8 153.6Q288.8 162.1 283.9 168.3Q279.1 174.5 270.8 176.5L292.8 210.6ZM271.7 154.3Q271.7 142.6 256.7 142.6H234.9V166.6H257.1Q264.3 166.6 268.0 163.3Q271.7 160.1 271.7 154.3Z M372.5 210.6 365.3 189.8H334.4L327.2 210.6H310.2L339.8 129.4H359.8L389.3 210.6ZM349.8 141.9 349.4 143.2Q348.9 145.3 348.1 147.9Q347.3 150.6 338.2 177.1H361.5L353.5 153.7L351.0 145.9Z M429.3 142.5V167.7H470.9V180.8H429.3V210.6H412.3V129.4H472.2V142.5Z M533.0 142.5V210.6H516.1V142.5H489.8V129.4H559.3V142.5Z",
  VOID:
    "M227.9 210.6H210.7L180.6 129.4H198.4L215.1 181.6Q216.6 186.7 219.4 196.9L220.6 192.0L223.5 181.6L240.2 129.4H257.7Z M357.4 169.7Q357.4 182.3 352.4 192.0Q347.3 201.6 338.0 206.7Q328.7 211.8 316.2 211.8Q297.1 211.8 286.2 200.5Q275.4 189.2 275.4 169.7Q275.4 150.1 286.2 139.2Q297.0 128.2 316.3 128.2Q335.6 128.2 346.5 139.3Q357.4 150.4 357.4 169.7ZM340.0 169.7Q340.0 156.5 333.8 149.1Q327.6 141.6 316.3 141.6Q304.9 141.6 298.7 149.0Q292.5 156.4 292.5 169.7Q292.5 183.0 298.9 190.7Q305.2 198.4 316.2 198.4Q327.6 198.4 333.8 190.9Q340.0 183.4 340.0 169.7Z M382.2 210.6V129.4H399.2V210.6Z M499.4 169.4Q499.4 182.0 494.4 191.3Q489.5 200.7 480.5 205.7Q471.5 210.6 459.8 210.6H427.0V129.4H456.4Q476.9 129.4 488.1 139.8Q499.4 150.1 499.4 169.4ZM482.3 169.4Q482.3 156.3 475.5 149.5Q468.7 142.6 456.0 142.6H444.0V197.5H458.4Q469.3 197.5 475.8 189.9Q482.3 182.4 482.3 169.4Z",
};

export function watermarkImageSrc(word: "DRAFT" | "VOID"): string {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 680 340'>` +
    `<path d='${WATERMARK_PATHS[word]}' transform='rotate(-28 340 170)' ` +
    `fill='#b91c1c' fill-opacity='0.1'/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
