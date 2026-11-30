import type { ensureIcon as ensureIconType } from '@server/lib/iconManager';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
);

describe('ensureIcon', () => {
  let dir: string;
  let ensureIcon: typeof ensureIconType;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-icon-'));
    vi.resetModules();
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    ({ ensureIcon } = await import('./iconManager'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const stored = () => fs.readdirSync(path.join(dir, 'config', 'icons'));

  it('writes a content-addressed file and returns its user URL', async () => {
    const url = await ensureIcon(SVG, 'svg');
    expect(url).toMatch(
      /^\/api\/v1\/posters\/icons\/user\/set-[0-9a-f]{16}\.svg$/
    );
    expect(stored()).toEqual([path.basename(url)]);
    expect(
      fs.readFileSync(path.join(dir, 'config', 'icons', path.basename(url)))
    ).toEqual(SVG);
  });

  it('writes nothing on the second call with the same bytes', async () => {
    const first = await ensureIcon(SVG, '.svg');
    const file = path.join(dir, 'config', 'icons', path.basename(first));
    const before = fs.statSync(file);
    const writes = vi.spyOn(fs.promises, 'writeFile');
    const second = await ensureIcon(SVG, 'svg');
    expect(second).toBe(first);
    expect(fs.statSync(file).ino).toBe(before.ino);
    expect(fs.statSync(file).mtimeMs).toBe(before.mtimeMs);
    expect(fs.readFileSync(file)).toEqual(SVG);
    expect(stored()).toHaveLength(1);
    expect(
      writes.mock.calls.every(([, , opts]) => (opts as any)?.flag === 'wx')
    ).toBe(true);
  });

  it('does not overwrite an existing file with different content', async () => {
    const url = await ensureIcon(SVG, 'svg');
    const file = path.join(dir, 'config', 'icons', path.basename(url));
    fs.writeFileSync(file, 'sentinel');
    await ensureIcon(SVG, 'svg');
    expect(fs.readFileSync(file, 'utf8')).toBe('sentinel');
  });

  it('different bytes get different names', async () => {
    const a = await ensureIcon(SVG, 'svg');
    const b = await ensureIcon(
      Buffer.concat([SVG, Buffer.from('<!-- x -->')]),
      'svg'
    );
    expect(a).not.toBe(b);
  });

  it('rejects a script SVG and writes nothing', async () => {
    const evil = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>'
    );
    await expect(ensureIcon(evil, 'svg')).rejects.toThrow(/scripts/);
    expect(fs.existsSync(path.join(dir, 'config', 'icons'))).toBe(false);
  });

  it('rejects an unsupported extension and oversize input', async () => {
    await expect(ensureIcon(SVG, 'exe')).rejects.toThrow(/Unsupported/);
    await expect(
      ensureIcon(Buffer.alloc(10 * 1024 * 1024 + 1), 'png')
    ).rejects.toThrow(/too large/);
  });

  it('processes rasters like uploadIcon and names them by the stored bytes', async () => {
    const big = await sharp({
      create: { width: 1600, height: 800, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();
    const url = await ensureIcon(big, 'png');
    const file = path.join(dir, 'config', 'icons', path.basename(url));
    const meta = await sharp(fs.readFileSync(file)).metadata();
    expect(meta.width).toBe(750);
    const again = await ensureIcon(fs.readFileSync(file), 'png');
    expect(again).toBe(url);
  });
});
