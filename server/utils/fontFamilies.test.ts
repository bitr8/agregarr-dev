import { describe, expect, it } from 'vitest';
import { parseFcList } from './fontFamilies';

describe('parseFcList', () => {
  const out = [
    '/usr/share/fonts/dejavu/DejaVuSans.ttf: DejaVu Sans',
    '/usr/share/fonts/x/Twemoji.ttf: Twemoji',
    '/config/fonts/Mine.otf: Mine Sans,Mine Sans Regular',
    '/usr/share/fonts/x/Thing.pfb: Not Loadable',
    '/home/u/.fonts/DejaVuSans.ttf: DejaVu Sans',
  ].join('\n');

  it('keeps ttf/otf families, drops emoji and other formats, prefers system paths', () => {
    expect([...parseFcList(out)]).toEqual([
      ['DejaVu Sans', '/usr/share/fonts/dejavu/DejaVuSans.ttf'],
      ['Mine Sans', '/config/fonts/Mine.otf'],
    ]);
  });
});
