/**
 * DRAFT / VOID print watermark as an inline SVG image (Step 5 task 5.4,
 * findings 51 + 214).
 *
 * The watermark used to be a real DOM text node (.pp-watermark in
 * ProfessionalPrintDocument). That put the word into the produced PDF's
 * text layer (51) and, as a positioned element painting over
 * non-positioned content, laid the rotated word across the document's
 * operative text (214). Rendering the stamp as image content fixes both:
 * an <img> never contributes to a PDF text layer, always prints (CSS
 * backgrounds can be dropped by a print dialog), and the .pp-watermark
 * rule paints it behind the page content.
 *
 * The treatment matches the old text stamp: pale red
 * (rgba(185, 28, 28, 0.1)), bold, rotated −28°.
 */
export function watermarkImageSrc(word: "DRAFT" | "VOID"): string {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 680 340'>` +
    `<text x='340' y='170' transform='rotate(-28 340 170)' fill='#b91c1c' fill-opacity='0.1' ` +
    `font-family='Arial, Helvetica, sans-serif' font-size='118' font-weight='700' ` +
    `letter-spacing='12' text-anchor='middle' dominant-baseline='middle'>${word}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
