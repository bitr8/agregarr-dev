import type * as IconManager from '@server/lib/iconManager';
import { randomBytes } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
);

const noisyPng = (width: number, height: number) =>
  sharp(randomBytes(width * height * 3), {
    raw: { width, height, channels: 3 },
  })
    .png()
    .toBuffer();

describe('ensureIcon', () => {
  let dir: string;
  let icons: string;
  let ensureIcon: typeof IconManager.ensureIcon;
  let prepareIcon: typeof IconManager.prepareIcon;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-icon-'));
    icons = path.join(dir, 'config', 'icons');
    vi.resetModules();
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    ({ ensureIcon, prepareIcon } = await import('./iconManager'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const stored = () => fs.readdirSync(icons);
  const fileOf = (url: string) => path.join(icons, path.basename(url));

  it('writes a content-addressed file and returns its user URL', async () => {
    const url = await ensureIcon(SVG, 'svg');
    expect(url).toMatch(
      /^\/api\/v1\/posters\/icons\/user\/set-[0-9a-f]{16}\.svg$/
    );
    expect(stored()).toEqual([path.basename(url)]);
    expect(fs.readFileSync(fileOf(url))).toEqual(SVG);
  });

  it('leaves the existing file untouched on the second call and no temp behind', async () => {
    const first = await ensureIcon(SVG, '.svg');
    const before = fs.statSync(fileOf(first));
    const second = await ensureIcon(SVG, 'svg');
    const after = fs.statSync(fileOf(second));
    expect(second).toBe(first);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(stored()).toEqual([path.basename(first)]);
  });

  it('throws when the file under the target name holds other bytes, and cleans up', async () => {
    const url = await ensureIcon(SVG, 'svg');
    fs.writeFileSync(fileOf(url), 'sentinel');
    await expect(ensureIcon(SVG, 'svg')).rejects.toThrow(
      /does not match its content hash/
    );
    expect(fs.readFileSync(fileOf(url), 'utf8')).toBe('sentinel');
    expect(stored()).toEqual([path.basename(url)]);
  });

  it('publishes by link, so the final file never appears half written', async () => {
    const link = vi.spyOn(fs.promises, 'link');
    const url = await ensureIcon(SVG, 'svg');
    expect(link).toHaveBeenCalledTimes(1);
    expect(path.basename(link.mock.calls[0][0] as string)).toMatch(/^\.tmp-/);
    expect(link.mock.calls[0][1]).toBe(fileOf(url));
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
    expect(fs.existsSync(icons)).toBe(false);
  });

  it('rejects an unsupported extension and oversize input', async () => {
    await expect(ensureIcon(SVG, 'exe')).rejects.toThrow(/Unsupported/);
    await expect(
      ensureIcon(Buffer.alloc(10 * 1024 * 1024 + 1), 'png')
    ).rejects.toThrow(/too large/);
  });

  it('shrinks big rasters, and the stored result is a fixed point', async () => {
    const big = await noisyPng(1600, 900);
    const url = await ensureIcon(big, 'png');
    const bytes = fs.readFileSync(fileOf(url));
    expect((await sharp(bytes).metadata()).width).toBe(750);
    expect(await ensureIcon(bytes, 'png')).toBe(url);
    expect(stored()).toEqual([path.basename(url)]);
  });

  it('stores a small PNG byte for byte', async () => {
    const small = await noisyPng(300, 200);
    const url = await ensureIcon(small, 'png');
    expect(fs.readFileSync(fileOf(url))).toEqual(small);
    expect(await ensureIcon(small, 'png')).toBe(url);
  });

  it('names rasters .png whatever extension came in', async () => {
    const jpeg = await sharp({
      create: { width: 20, height: 20, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer();
    for (const ext of ['jpg', 'jpeg', 'webp', 'png']) {
      expect(await ensureIcon(jpeg, ext)).toMatch(/\.png$/);
    }
  });

  it('prepareIcon computes the name and bytes without touching disk', async () => {
    const small = await noisyPng(100, 100);
    const { bytes, filename } = await prepareIcon(small, 'png');
    expect(bytes).toEqual(small);
    expect(filename).toMatch(/^set-[0-9a-f]{16}\.png$/);
    expect((await prepareIcon(SVG, 'svg')).filename).toMatch(/\.svg$/);
    expect(fs.existsSync(path.join(dir, 'config'))).toBe(false);
    expect(path.basename(await ensureIcon(small, 'png'))).toBe(filename);
  });
});
