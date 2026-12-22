import { describe, expect, it, vi } from 'vitest';
import Settings from './settings';

const make = () => {
  const settings = new Settings();
  vi.spyOn(settings, 'save').mockImplementation(() => undefined as never);
  const data = (
    settings as unknown as {
      data: {
        main: { allowedPlexUserIds?: number[] };
        completedMigrations?: string[];
      };
    }
  ).data;
  return { settings, data };
};

describe('migrateSeedAllowedPlexUsers', () => {
  it('seeds existing users once', () => {
    const { settings, data } = make();
    settings.migrateSeedAllowedPlexUsers([200, 300, 200]);
    expect(data.main.allowedPlexUserIds).toEqual([200, 300]);
    expect(data.completedMigrations).toContain('seed-allowed-plex-users');
  });

  it('a second run changes nothing, so a removed user stays removed', () => {
    const { settings, data } = make();
    settings.migrateSeedAllowedPlexUsers([200, 300]);
    data.main.allowedPlexUserIds = [300];
    settings.migrateSeedAllowedPlexUsers([200, 300]);
    expect(data.main.allowedPlexUserIds).toEqual([300]);
    data.main.allowedPlexUserIds = [];
    settings.migrateSeedAllowedPlexUsers([200, 300]);
    expect(data.main.allowedPlexUserIds).toEqual([]);
  });

  it('a fresh install stays empty', () => {
    const { settings, data } = make();
    settings.migrateSeedAllowedPlexUsers([]);
    expect(data.main.allowedPlexUserIds).toEqual([]);
  });

  it('does not overwrite a list the owner already set', () => {
    const { settings, data } = make();
    data.main.allowedPlexUserIds = [400];
    settings.migrateSeedAllowedPlexUsers([200]);
    expect(data.main.allowedPlexUserIds).toEqual([400]);
  });
});
