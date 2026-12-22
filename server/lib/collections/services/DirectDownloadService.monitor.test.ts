import { resolveSonarrMonitorType } from '@server/lib/collections/services/DirectDownloadService';
import { describe, expect, it } from 'vitest';

describe('resolveSonarrMonitorType', () => {
  it('adds unmonitored when Monitor by Default is off, whatever monitorType says', () => {
    expect(
      resolveSonarrMonitorType(
        {},
        { monitorByDefault: false, monitorType: 'all' }
      )
    ).toBe('none');
  });

  it('leaves existing configs alone when Monitor by Default is on or unset', () => {
    expect(
      resolveSonarrMonitorType(
        {},
        { monitorByDefault: true, monitorType: 'future' }
      )
    ).toBe('future');
    expect(resolveSonarrMonitorType({}, { monitorType: 'recent' })).toBe(
      'recent'
    );
    expect(resolveSonarrMonitorType({}, {})).toBe('all');
  });

  it('lets a collection-level monitor type override the server setting', () => {
    expect(
      resolveSonarrMonitorType(
        { directDownloadSonarrMonitorType: 'missing' },
        { monitorByDefault: false }
      )
    ).toBe('missing');
  });
});
