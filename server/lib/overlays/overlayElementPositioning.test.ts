/**
 * Element positioning: the unrotated buffer's centre is the element's anchor
 * point. sharp.rotate() expands the canvas, so a rotated element must be
 * placed by centring the expanded box where the unrotated buffer's centre
 * would sit — not by anchoring the expanded box's top-left at element.x/y.
 */
import sharp, { type OverlayOptions } from 'sharp';
import { describe, expect, it } from 'vitest';

import type { OverlayElement } from '@server/entity/OverlayTemplate';

import { getSettings } from '@server/lib/settings';
import { overlayTemplateRenderer } from './OverlayTemplateRenderer';
import {
  AGREGARR_OVERLAY_MARKER,
  getRecognizedPosterOwnershipMarker,
  hasAgregarrOverlayMarker,
} from './posterOwnershipMetadata';
import { createSampleOverlayContext } from './sampleOverlayContext';

const withPosterizarr = async (fn: () => Promise<void>) => {
  const overlays = getSettings().overlays;
  if (!overlays) throw new Error('Missing default overlay settings');
  const previous = overlays.posterizarrIntegrationEnabled;
  overlays.posterizarrIntegrationEnabled = true;
  try {
    await fn();
  } finally {
    overlays.posterizarrIntegrationEnabled = previous;
  }
};

const tile = (
  rotation?: number,
  box: Partial<OverlayElement> = {}
): OverlayElement => ({
  id: 'tile-1',
  layerOrder: 0,
  type: 'tile',
  x: 100,
  y: 200,
  width: 200,
  height: 100,
  rotation,
  properties: { fillColor: '#ff0000', fillOpacity: 100 },
  ...box,
});

const renderOne = async (
  element: OverlayElement,
  posterW = 1000,
  posterH = 1500
): Promise<OverlayOptions> => {
  const overlays = await overlayTemplateRenderer.renderOverlayElements(
    posterW,
    posterH,
    { width: 1000, height: 1500, elements: [element] },
    createSampleOverlayContext('movie')
  );
  expect(overlays).toHaveLength(1);
  const overlay = overlays?.[0];
  if (!overlay) throw new Error('no overlay rendered');
  return overlay;
};

const addJpegComment = (jpeg: Buffer, comment: string): Buffer => {
  const commentBytes = Buffer.from(comment, 'utf8');
  const commentSegment = Buffer.alloc(commentBytes.length + 4);
  commentSegment[0] = 0xff;
  commentSegment[1] = 0xfe;
  commentSegment.writeUInt16BE(commentBytes.length + 2, 2);
  commentBytes.copy(commentSegment, 4);

  // JPEG starts with the two-byte SOI marker. A COM segment can follow it.
  return Buffer.concat([jpeg.subarray(0, 2), commentSegment, jpeg.subarray(2)]);
};

const exifOrientation = (exif?: Buffer): number | undefined => {
  if (!exif) return undefined;
  const tiff = exif.subarray(
    exif.indexOf('II*') >= 0 ? exif.indexOf('II*') : 0
  );
  const count = tiff.readUInt16LE(tiff.readUInt32LE(4));
  for (let i = 0; i < count; i++) {
    const entry = tiff.readUInt32LE(4) + 2 + i * 12;
    if (tiff.readUInt16LE(entry) === 0x0112)
      return tiff.readUInt16LE(entry + 8);
  }
  return undefined;
};

describe('overlay element positioning', () => {
  it("keeps an ownership marker inside Posterizarr's first-64-KiB scan", () =>
    withPosterizarr(async () => {
      const width = 1000;
      const height = 1500;
      const posterizarrMarker = 'created with posterizarr';
      const pixels = Buffer.alloc(width * height * 3);
      let randomState = 0x12345678;

      // Deterministic noise keeps the encoded poster larger than 64 KiB. A tiny
      // fixture would not catch WebP moving EXIF behind the compressed pixels.
      for (let index = 0; index < pixels.length; index += 1) {
        randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
        pixels[index] = randomState >>> 24;
      }

      const sourceWithoutComment = await sharp(pixels, {
        raw: { width, height, channels: 3 },
      })
        .jpeg({ quality: 92 })
        .toBuffer();
      const source = addJpegComment(sourceWithoutComment, posterizarrMarker);

      const output = await overlayTemplateRenderer.compositeOverlays(
        source,
        []
      );
      const metadata = await sharp(output).metadata();
      const posterizarrFastScan = output
        .subarray(0, 65_537)
        .toString('utf8')
        .toLowerCase();

      expect(output.length).toBeGreaterThan(65_537);
      expect(getRecognizedPosterOwnershipMarker(source)).toBe(
        posterizarrMarker
      );
      expect(metadata.format).toBe('jpeg');
      expect(metadata.exif).toBeDefined();
      expect(metadata.exif?.toString('latin1')).toContain(
        AGREGARR_OVERLAY_MARKER
      );
      expect(posterizarrFastScan).toContain(
        AGREGARR_OVERLAY_MARKER.toLowerCase()
      );
    }));

  it('honours the configured JPEG quality and keeps full chroma detail', () =>
    withPosterizarr(async () => {
      const pixels = Buffer.alloc(256 * 256 * 3);
      for (let index = 0; index < pixels.length; index += 3) {
        pixels[index] = index % 255;
        pixels[index + 1] = (index * 3) % 255;
        pixels[index + 2] = (index * 7) % 255;
      }
      const source = await sharp(pixels, {
        raw: { width: 256, height: 256, channels: 3 },
      })
        .png()
        .toBuffer();

      const quality60 = await overlayTemplateRenderer.compositeOverlays(
        source,
        [],
        60
      );
      const quality100 = await overlayTemplateRenderer.compositeOverlays(
        source,
        [],
        100
      );
      const metadata = await sharp(quality100).metadata();

      expect(quality100.length).toBeGreaterThan(quality60.length);
      expect(metadata.chromaSubsampling).toBe('4:4:4');
    }));

  it('anchors a non-rotated element top-left at element.x/y', async () => {
    const overlay = await renderOne(tile());
    expect(overlay.left).toBe(100);
    expect(overlay.top).toBe(200);
  });

  it('embeds the Agregarr marker in WebP output when Posterizarr is off', async () => {
    const poster = await sharp({
      create: { width: 200, height: 300, channels: 3, background: '#123456' },
    })
      .png()
      .toBuffer();
    const plainWebp = await sharp(poster).webp().toBuffer();
    const output = await overlayTemplateRenderer.compositeOverlays(poster, [
      await renderOne(
        tile(undefined, { x: 10, y: 10, width: 50, height: 50 }),
        200,
        300
      ),
    ]);
    expect(output.subarray(0, 4).toString()).toBe('RIFF');
    expect(hasAgregarrOverlayMarker(output)).toBe(true);
    expect(hasAgregarrOverlayMarker(plainWebp)).toBe(false);
  });

  it('does not carry source Orientation, XMP or GPS into WebP output', async () => {
    const xmp =
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="33,51.5S"/></rdf:RDF></x:xmpmeta>';
    const poster = await sharp({
      create: { width: 200, height: 300, channels: 3, background: '#123456' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withXmp(xmp)
      .toBuffer();
    expect((await sharp(poster).metadata()).orientation).toBe(6);
    const output = await overlayTemplateRenderer.compositeOverlays(poster, []);
    const metadata = await sharp(output).metadata();
    expect(exifOrientation(metadata.exif)).not.toBe(6);
    expect(exifOrientation(metadata.exif) ?? 1).toBe(1);
    expect(metadata.xmp).toBeUndefined();
    expect(metadata.width).toBe(200);
    expect(metadata.height).toBe(300);
    expect(output.toString('latin1')).not.toContain('GPSLatitude');
    expect(hasAgregarrOverlayMarker(output)).toBe(true);
  });

  it('keeps a 90-degree rotated element centred on the element box', async () => {
    const overlay = await renderOne(tile(90));
    // 200x100 buffer rotated 90 becomes 100x200; centre stays at (200, 250)
    expect(overlay.left).toBe(150);
    expect(overlay.top).toBe(150);
  });

  it('keeps a 45-degree rotated element centred on the element box', async () => {
    const overlay = await renderOne(tile(45));
    const meta = await sharp(overlay.input as Buffer).metadata();
    const width = meta.width ?? NaN;
    const height = meta.height ?? NaN;
    expect(width).toBeGreaterThan(200);
    expect((overlay.left ?? NaN) + Math.round(width / 2)).toBe(200);
    expect((overlay.top ?? NaN) + Math.round(height / 2)).toBe(250);
  });

  it('scales the anchor with the poster', async () => {
    const overlay = await renderOne(tile(90), 500, 750);
    // scale 0.5: element centre (100, 125); rotated buffer 50x100
    expect(overlay.left).toBe(75);
    expect(overlay.top).toBe(75);
  });

  it('adds the centering offset on a non-2:3 poster', async () => {
    const overlay = await renderOne(tile(90), 1000, 1000);
    // scale 2/3, offsetX 166.7; buffer 133x67 rotated 90 becomes 67x133
    expect(overlay.left).toBe(266);
    expect(overlay.top).toBe(100);
  });

  it('crops an oversize element to the poster instead of shrinking it', async () => {
    const overlay = await renderOne(
      tile(undefined, { x: 0, y: 200, width: 1400, height: 100 })
    );
    const meta = await sharp(overlay.input as Buffer).metadata();
    expect(overlay.left).toBe(0);
    expect(overlay.top).toBe(200);
    expect(meta.width).toBe(1000);
    expect(meta.height).toBe(100);
  });

  it('crops an oversize element hanging off the left edge', async () => {
    const overlay = await renderOne(
      tile(undefined, { x: -300, y: 200, width: 1400, height: 100 })
    );
    const meta = await sharp(overlay.input as Buffer).metadata();
    expect(overlay.left).toBe(0);
    expect(meta.width).toBe(1000);
    expect(meta.height).toBe(100);
  });

  it('skips an oversize element that lands entirely off the poster', async () => {
    const overlays = await overlayTemplateRenderer.renderOverlayElements(
      1000,
      1500,
      {
        width: 1000,
        height: 1500,
        elements: [
          tile(undefined, { x: 0, y: 1600, width: 1400, height: 100 }),
        ],
      },
      createSampleOverlayContext('movie')
    );
    expect(overlays).toEqual([]);
  });

  it('keeps an oversize rotated corner banner at full thickness', async () => {
    const poster = await sharp({
      create: { width: 1000, height: 1500, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    const banner = await renderOne(
      tile(-45, { x: -547, y: -44, width: 1280, height: 300 })
    );
    const output = await sharp(
      await overlayTemplateRenderer.compositeOverlays(poster, [banner])
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    // Banner's inner edge sits on x + y = 411; (180, 180) is just inside it
    const at = (x: number, y: number) =>
      output.data[(y * output.info.width + x) * output.info.channels];
    expect(at(180, 180)).toBeGreaterThan(200);
    expect(at(240, 240)).toBeLessThan(50);
  });
});
