import { getRepository } from '@server/datasource';
import { generatePosterBuffer } from '@server/lib/posterGeneration';
import { applyTemplate } from '@server/lib/posterTemplates';
import logger from '@server/logger';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ACTIVE_IDS = new Set([1, 3]);

vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/posterTemplates', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyTemplate: vi.fn(async (id: number) => {
    if (!ACTIVE_IDS.has(id)) throw new Error(`Template ${id} not found`);
    return Buffer.from('png');
  }),
}));

const rows = [
  { id: 1, name: 'Default', isDefault: true },
  { id: 3, name: 'Separator', isDefault: false },
];

const findOne = async ({ where }: { where: Record<string, unknown> }) =>
  rows.find(
    (r) =>
      ACTIVE_IDS.has(r.id) &&
      Object.entries(where).every(
        ([k, v]) => k === 'isActive' || r[k as keyof typeof r] === v
      )
  ) ?? null;

describe('generatePosterBuffer with an inactive template', () => {
  beforeEach(() => {
    vi.mocked(getRepository).mockReturnValue({ findOne } as never);
    vi.mocked(applyTemplate).mockClear();
    vi.mocked(logger.warn).mockClear();
  });

  it('renders with the default template and warns naming the missing id', async () => {
    const buffer = await generatePosterBuffer({
      collectionName: 'Neon Noir',
      autoPosterTemplate: 9,
    });

    expect(buffer.length).toBeGreaterThan(0);
    expect(vi.mocked(applyTemplate).mock.calls[0][0]).toBe(1);
    const warning = vi.mocked(logger.warn).mock
      .calls[0][0] as unknown as string;
    expect(warning).toContain('9');
    expect(warning).toContain('template 1');
  });

  it('leaves an active template untouched', async () => {
    await generatePosterBuffer({
      collectionName: 'Neon Noir',
      autoPosterTemplate: 3,
    });

    expect(vi.mocked(applyTemplate).mock.calls[0][0]).toBe(3);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
