import path from 'path';
import { describe, expect, it } from 'vitest';
import { resolvePublicAssetPath } from './publicAssetPath';

const root = path.resolve(process.cwd(), 'public', 'assets');

describe('resolvePublicAssetPath', () => {
  it('resolves paths inside public/assets', () => {
    expect(resolvePublicAssetPath('mapped-icons/networks/ABC TV.png')).toBe(
      path.join(root, 'mapped-icons/networks/ABC TV.png')
    );
  });

  it('rejects paths that escape public/assets', () => {
    expect(() => resolvePublicAssetPath('../../config/settings.json')).toThrow(
      'Invalid asset path'
    );
    expect(() => resolvePublicAssetPath('/etc/passwd')).toThrow(
      'Invalid asset path'
    );
    expect(() => resolvePublicAssetPath('../assets-evil/x.png')).toThrow(
      'Invalid asset path'
    );
  });
});
