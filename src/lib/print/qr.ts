// QR code for the printed documents, generated locally (no external service).
import QRCode from "qrcode";
import { POLICIES_URL } from "./policies";

export const TERMS_URL = POLICIES_URL;
export { POLICIES_URL };

/**
 * Caption printed under the QR on every print that carries one
 * (finding 1646): the QR encodes only the policies URL — it verifies
 * nothing about the document — so the caption says exactly what the
 * scan does and must never promise verification.
 */
export const QR_CAPTION = "Scan to view our policies" as const;

/** Inline SVG markup for a QR code pointing at `url`. */
export function qrSvg(url: string = POLICIES_URL): Promise<string> {
  return QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M" });
}
