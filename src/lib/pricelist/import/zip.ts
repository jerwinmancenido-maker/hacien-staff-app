/**
 * A bounded ZIP reader for XLSX containers — plan §3.1 (sandboxed parse)
 * and §3.1.1(d) (limits), acceptance AT-I2 (zip-bomb fixture).
 *
 * Written on node:zlib instead of a zip library so the sandbox bounds
 * are enforced BEFORE anything is inflated: the central directory is
 * read first and every entry's declared uncompressed size, the entry
 * count, the total uncompressed size and each entry's compression
 * ratio are checked against the import limits before a single byte is
 * decompressed. Inflation itself is capped at the declared size, so a
 * lying directory cannot inflate past its own claim either. Only
 * stored (0) and deflate (8) entries are supported — that is all a
 * spreadsheet container legitimately uses.
 */
import { inflateRawSync } from "node:zlib";
import type { PricelistImportLimits } from "../import-limits";
import { PricelistRuleError } from "../errors";

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function findEndOfCentralDirectory(buf: Buffer): number {
  // EOCD is at least 22 bytes, with up to 64KB of trailing comment.
  const min = Math.max(0, buf.length - 22 - 65_536);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new PricelistRuleError("That XLSX file is not a readable zip archive (no end-of-directory record).");
}

function readDirectory(buf: Buffer, limits: PricelistImportLimits): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(buf);
  const count = buf.readUInt16LE(eocd + 10);
  if (count > limits.maxZipEntries) {
    throw new PricelistRuleError(
      `That XLSX file holds ${count} zip entries — over the import limit of ${limits.maxZipEntries}.`,
    );
  }
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;
  for (let i = 0; i < count; i++) {
    // Directory offsets are file-supplied: one pointing outside the
    // buffer is a malformed container (a rule refusal), never a raw
    // RangeError out of Buffer's reads (hunt Minor 1).
    if (offset < 0 || offset + 46 > buf.length) {
      throw new PricelistRuleError("That XLSX file's zip directory points outside the file.");
    }
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new PricelistRuleError("That XLSX file's zip directory is malformed.");
    }
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLen);
    if (method !== 0 && method !== 8) {
      throw new PricelistRuleError(`That XLSX file uses an unsupported zip compression (method ${method}).`);
    }
    totalUncompressed += uncompressedSize;
    if (uncompressedSize > limits.maxUncompressedBytes) {
      throw new PricelistRuleError(
        `One part of that XLSX file ("${name}") expands to ${uncompressedSize} bytes — over the uncompressed import limit.`,
      );
    }
    if (
      compressedSize > 0 &&
      uncompressedSize > 1_048_576 &&
      uncompressedSize / compressedSize > limits.maxCompressionRatio
    ) {
      throw new PricelistRuleError(
        `One part of that XLSX file ("${name}") compresses suspiciously hard (${Math.round(uncompressedSize / compressedSize)}:1) — refused as a possible zip bomb.`,
      );
    }
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  if (totalUncompressed > limits.maxUncompressedBytes) {
    throw new PricelistRuleError(
      `That XLSX file expands to ${totalUncompressed} bytes in total — over the uncompressed import limit of ${limits.maxUncompressedBytes}.`,
    );
  }
  return entries;
}

/** Read one named entry's uncompressed bytes, or null when absent. */
export function readZipEntry(buf: Buffer, limits: PricelistImportLimits, wanted: string): Buffer | null {
  const entry = readDirectory(buf, limits).find((e) => e.name === wanted);
  if (!entry) return null;
  const at = entry.localOffset;
  if (at < 0 || at + 30 > buf.length) {
    throw new PricelistRuleError("That XLSX file's zip data points outside the file.");
  }
  if (buf.readUInt32LE(at) !== 0x04034b50) {
    throw new PricelistRuleError("That XLSX file's zip data is malformed.");
  }
  const nameLen = buf.readUInt16LE(at + 26);
  const extraLen = buf.readUInt16LE(at + 28);
  const dataStart = at + 30 + nameLen + extraLen;
  if (dataStart > buf.length || dataStart + entry.compressedSize > buf.length) {
    throw new PricelistRuleError("That XLSX file's zip data is truncated.");
  }
  const raw = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) {
    if (raw.length !== entry.uncompressedSize) {
      throw new PricelistRuleError("That XLSX file's zip data is truncated.");
    }
    return Buffer.from(raw);
  }
  const out = inflateRawSync(raw, { maxOutputLength: entry.uncompressedSize + 1 });
  if (out.length !== entry.uncompressedSize) {
    throw new PricelistRuleError("That XLSX file's zip data does not inflate to its declared size.");
  }
  return out;
}

/** Names of all entries (directory only — nothing is inflated). */
export function listZipEntries(buf: Buffer, limits: PricelistImportLimits): string[] {
  return readDirectory(buf, limits).map((e) => e.name);
}
