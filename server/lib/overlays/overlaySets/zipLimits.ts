export const MAX_ZIP_ENTRIES = 100;
export const MAX_ZIP_EXPANDED_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRY_BYTES = 20 * 1024 * 1024;
export const MAX_ZIP_RATIO = 1000;
export const MAX_ZIP_UPLOAD_BYTES = 50 * 1024 * 1024;

export function validateZipEntries(
  entries: Record<string, { size: number; compressedSize: number }>,
  maxRatio = MAX_ZIP_RATIO
): void {
  const keys = Object.keys(entries);
  if (keys.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Archive has too many entries (${keys.length})`);
  }
  let totalExpanded = 0;
  for (const name of keys) {
    const entry = entries[name];
    if (entry.size > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`Entry too large: ${name}`);
    }
    if (entry.size > 0 && entry.compressedSize === 0) {
      throw new Error(`Invalid entry metadata: ${name}`);
    }
    if (
      entry.compressedSize > 0 &&
      entry.size / entry.compressedSize > maxRatio
    ) {
      throw new Error(`Suspicious compression ratio: ${name}`);
    }
    totalExpanded += entry.size;
  }
  if (totalExpanded > MAX_ZIP_EXPANDED_BYTES) {
    throw new Error(`Archive expanded size exceeds limit`);
  }
}
