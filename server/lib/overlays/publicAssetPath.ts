import path from 'path';

export function resolvePublicAssetPath(relative: string): string {
  const root = path.resolve(process.cwd(), 'public', 'assets');
  const resolved = path.resolve(root, relative);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error('Invalid asset path');
  }
  return resolved;
}
