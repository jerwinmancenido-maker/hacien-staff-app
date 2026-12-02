/** Read lengths as desktop pixels. Phone scale wraps geometry in
 * calc(Npx * var(--ui-scale, 1)) and text in calc(Npx * var(--ui-text-scale, 1));
 * both variables are 1 at desktop width, so both unwrap to Npx. */
export function desktopCss(css: string): string {
  return css
    .replace(/calc\((-?(?:\d+\.\d+|\d+|\.\d+)px) \* var\(--ui-scale, 1\)\)/g, "$1")
    .replace(/calc\((-?(?:\d+\.\d+|\d+|\.\d+)px) \* var\(--ui-text-scale, 1\)\)/g, "$1");
}
