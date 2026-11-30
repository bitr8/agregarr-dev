import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export function parseFcList(stdout: string): Map<string, string> {
  const fontMap = new Map<string, string>();
  const lines = stdout
    .trim()
    .split('\n')
    .filter((line) => line.trim());

  for (const line of lines) {
    // fc-list format: "/path/to/font.ttf: Family Name:style=Style"
    const parts = line.split(':');
    if (parts.length >= 2) {
      const filePath = parts[0].trim();
      let family = parts[1].trim();
      family = family.split(',')[0].trim();

      if (
        family.toLowerCase().includes('emoji') ||
        family.toLowerCase().includes('symbol') ||
        family.toLowerCase().includes('noto color')
      ) {
        continue;
      }

      if (filePath.endsWith('.ttf') || filePath.endsWith('.otf')) {
        if (!fontMap.has(family) || filePath.startsWith('/usr/share/fonts/')) {
          fontMap.set(family, filePath);
        }
      }
    }
  }
  return fontMap;
}

export async function listFcFonts(): Promise<Map<string, string>> {
  const { stdout } = await execAsync('fc-list : family file');
  return parseFcList(stdout);
}

export async function getInstalledFontFamilies(): Promise<Set<string>> {
  return new Set([...(await listFcFonts()).keys()].map((f) => f.toLowerCase()));
}
