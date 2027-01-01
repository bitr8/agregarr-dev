import PlexAPI from '@server/api/plexapi';
import type { PlexMetadataSafeResult } from '@server/api/plexMetadataClassify';
import { classifyCollectionKey } from '@server/api/plexMetadataClassify';
import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import { placeholdersEnabled } from '@server/constants/placeholders';
import { getRepository } from '@server/datasource';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { getAdminUser } from '@server/lib/collections/core/CollectionUtilities';
import { CloudflareSolver } from '@server/lib/collections/utils/CloudflareSolver';
import { LetterboxdHttpClient } from '@server/lib/collections/utils/LetterboxdHttpClient';
import { probeSeerrIgnorePatterns } from '@server/lib/placeholders/seerrIgnorePatterns';
import {
  exploitedCvesFor,
  plexUnsupportedMessage,
  plexVersionAtLeast,
  setPlexServerVersion,
} from '@server/lib/plexVersion';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { appDataPath } from '@server/utils/appDataVolume';
import { scrubSecrets } from '@server/utils/logRedaction';
import { isOnContainerRootFs } from '@server/utils/mountedVolume';
import axios from 'axios';
import { accessSync, constants, unlinkSync, writeFileSync } from 'fs';
import path from 'path';

type HealthCheckStatus = 'ok' | 'warning' | 'error' | 'skipped';

export interface HealthCheck {
  id: string;
  name: string;
  run: () => Promise<{ status: HealthCheckStatus; message?: string }>;
}

export interface HealthCheckResult {
  id: string;
  name: string;
  status: HealthCheckStatus;
  message?: string;
  durationMs: number;
  checkedAt: string;
}

export interface HealthStatusResponse {
  status: 'ok' | 'warning' | 'error' | 'unknown' | 'disabled';
  checkedAt: string | null;
  checks: (HealthCheckResult & { silenced: boolean })[];
}

const CHECK_TIMEOUT_MS = 10_000;
const SLOW_PROBE_CHECK_TIMEOUT_MS = 15_000;
const RATINGS_PROXY_TIMEOUT_MS = 12_000;
const SOLVER_PROBE_TIMEOUT_MS = 10_000;

const results = new Map<string, HealthCheckResult>();
let lastRunAt: string | null = null;
let running = false;

export const healthCheckRunning = () => running;

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`Health check timed out after ${ms}ms`)),
        ms
      )
    ),
  ]);

const isTimeoutError = (e: unknown): boolean => {
  const err = e as {
    name?: string;
    code?: string;
    cause?: { code?: string };
  };
  return (
    err?.name === 'TimeoutError' ||
    err?.code === 'ECONNABORTED' ||
    err?.code === 'ETIMEDOUT' ||
    err?.code === 'UND_ERR_CONNECT_TIMEOUT' ||
    err?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT'
  );
};

const sanitize = (msg: string): string => scrubSecrets(msg).slice(0, 200);

// axios on Node 22 leaves .message empty for a refused localhost; the reason is in .code
export const errorText = (err: unknown): string => {
  if (!(err instanceof Error)) return String(err);
  const codes = [
    (err as { code?: string }).code,
    (err.cause as { code?: string } | undefined)?.code,
  ].filter((c): c is string => !!c && !err.message.includes(c));
  return [err.message, ...new Set(codes)].filter(Boolean).join(' ');
};

// Hint goes before the raw error: sanitize() truncates at 200 chars
export const connectionHint = (msg: string, host: string): string => {
  if (/status code 40[13]/.test(msg))
    return 'Access denied. Check the API key or any reverse proxy in front of the service';
  if (/status code 404/.test(msg)) return 'Got a 404. Check the URL base';
  if (/status code 5\d\d/.test(msg))
    return 'The service returned an error. Check its logs';
  if (/certificate|SSL|EPROTO/i.test(msg))
    return 'SSL error. Check "Use SSL" and the service\'s certificate';
  if (/^(localhost|127\.0\.0\.1|::1|\[::1\])$/i.test(host))
    return `If Agregarr runs in Docker, ${host} points back to the Agregarr container. Use the server IP or container name`;
  if (msg.includes('ECONNREFUSED'))
    return 'Nothing answered at that address. Check the host, port, and that the service is running';
  if (msg.includes('ENOTFOUND') || msg.includes('EAI_AGAIN'))
    return "Hostname won't resolve. Use the IP, or put both containers on the same Docker network";
  if (/ETIMEDOUT|EHOSTUNREACH|timeout/i.test(msg))
    return 'No reply in time. Check the network or firewall between Agregarr and the service';
  return "Couldn't connect";
};

const outageHint = (msg: string): string =>
  /timeout|aborted|returned 5\d\d/i.test(msg)
    ? "Looks like a short outage there; if it keeps happening, check the container's internet access and DNS."
    : "Check the container's internet access and DNS.";

// Capture native DateTimeFormat before the SSR polyfill replaces global Intl
const NativeDateTimeFormat = Intl.DateTimeFormat;

// Track consecutive failures per check for transient-tolerance
const failureCounts = new Map<string, number>();

// --- Individual checks ---

const connectionPlexCheck: HealthCheck = {
  id: 'connection:plex',
  name: 'Plex Connection',

  run: async () => {
    const settings = getSettings();
    if (!settings.plex.ip) return { status: 'skipped' };

    const admin = await getAdminUser();
    if (!admin?.plexToken) {
      return { status: 'error', message: 'No Plex admin user configured' };
    }

    try {
      const plex = new PlexAPI({ plexToken: admin.plexToken });
      const status = await plex.getStatus();
      const mc = status?.MediaContainer;
      const name = mc?.friendlyName;
      const version = mc?.version;
      setPlexServerVersion(version);
      return {
        status: 'ok',
        message: name
          ? `Connected to ${name}${version ? ` (v${version})` : ''}`
          : undefined,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let hint = '';
      if (msg.includes('ECONNREFUSED'))
        hint = ' — check IP address and that Plex is running';
      else if (msg.includes('ETIMEDOUT') || msg.includes('EHOSTUNREACH'))
        hint = ' — check network/firewall between containers';
      else if (msg.includes('401') || msg.includes('Unauthorized'))
        hint = ' — Plex token may be expired, try re-authenticating';
      else if (msg.includes('certificate') || msg.includes('SSL'))
        hint = ' — SSL mismatch, check "Use SSL" setting matches Plex config';
      return {
        status: 'error',
        message: sanitize(`Plex unreachable${hint}: ${msg}`),
      };
    }
  },
};

export const plexVersionCheck: HealthCheck = {
  id: 'plex-version',
  name: 'Plex Version',

  run: async () => {
    if (!getSettings().plex.ip) return { status: 'skipped' };
    const admin = await getAdminUser();
    if (!admin?.plexToken) return { status: 'skipped' };

    let version: string | undefined;
    try {
      const status = await new PlexAPI({
        plexToken: admin.plexToken,
      }).getStatus();
      version = status?.MediaContainer?.version;
    } catch {
      return { status: 'skipped' }; // connection:plex reports reachability
    }
    if (!version) return { status: 'skipped' };

    setPlexServerVersion(version);
    if (!plexVersionAtLeast(version, '0.0.0')) return { status: 'skipped' };
    if (exploitedCvesFor(version).length === 0) {
      return { status: 'ok', message: `Plex Media Server ${version}` };
    }
    return { status: 'error', message: plexUnsupportedMessage(version) };
  },
};

const buildConnectionArrCheck = (
  service: 'sonarr' | 'radarr'
): HealthCheck => ({
  id: `connection:${service}`,
  name: `${service[0].toUpperCase()}${service.slice(1)} Connection`,

  run: async () => {
    const settings = getSettings();
    const instances =
      service === 'sonarr'
        ? settings.sonarr.filter((i) => i.syncEnabled !== false)
        : settings.radarr.filter((i) => i.syncEnabled !== false);
    if (!instances.length) return { status: 'skipped' };

    const failures: string[] = [];
    for (const inst of instances) {
      try {
        const ApiClass = service === 'sonarr' ? SonarrAPI : RadarrAPI;
        const api = new ApiClass({
          apiKey: inst.apiKey,
          url: ApiClass.buildUrl(inst, '/api/v3'),
        });
        await api.getSystemStatus();
      } catch (err) {
        const baseUrl = `${inst.useSsl ? 'https' : 'http'}://${inst.hostname}:${
          inst.port
        }`;
        const msg = errorText(err);
        failures.push(
          sanitize(
            `'${inst.name}' (${baseUrl}): ${connectionHint(
              msg,
              inst.hostname
            )}. ${msg}`
          )
        );
      }
    }

    if (!failures.length) {
      return {
        status: 'ok',
        message: `${instances.length}/${
          instances.length
        } ${service[0].toUpperCase()}${service.slice(1)} instance${
          instances.length === 1 ? '' : 's'
        } reachable`,
      };
    }
    return {
      status: failures.length === instances.length ? 'error' : 'warning',
      message: failures.join('; '),
    };
  },
});

const connectionTmdbCheck: HealthCheck = {
  id: 'connection:tmdb',
  name: 'TMDB Connection',

  run: async () => {
    try {
      const res = await fetch(
        'https://api.themoviedb.org/3/configuration?api_key=74fc2350fc03cafb0ca5bffbff32e3b5',
        { signal: AbortSignal.timeout(5000) }
      );
      if (!res.ok) throw new Error(`TMDB returned ${res.status}`);
      return { status: 'ok' };
    } catch (err) {
      return {
        status: 'warning',
        message: sanitize(
          `TMDB didn't reply. ${outageHint(errorText(err))} ${errorText(err)}`
        ),
      };
    }
  },
};

const connectionRatingsProxyCheck: HealthCheck = {
  id: 'connection:ratings-proxy',
  name: 'Ratings Proxy',

  run: async () => {
    try {
      const res = await fetch('https://api.agregarr.org', {
        signal: AbortSignal.timeout(RATINGS_PROXY_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Ratings proxy returned ${res.status}`);
      const body = (await res.json()) as Record<string, unknown>;
      if (!body.name) throw new Error('Unexpected response from ratings proxy');
      return { status: 'ok' };
    } catch (err) {
      return {
        status: 'warning',
        message: sanitize(
          `The ratings service didn't reply. ${outageHint(
            errorText(err)
          )} ${errorText(err)}`
        ),
      };
    }
  },
};

export const connectionFlareSolverrCheck: HealthCheck = {
  id: 'connection:flaresolverr',
  name: 'Cloudflare Solver Connection',

  run: async () => {
    const solvers = (getSettings().main.cloudflareSolvers ?? []).filter(
      (s) => s?.url
    );
    if (!solvers.length) return { status: 'skipped' };

    // Parallel so one dead solver doesn't delay the others' messages
    let busy = 0;
    const probes = await Promise.allSettled(
      solvers.map(async (solver) => {
        try {
          await axios.get(solver.url.replace(/\/+$/, ''), {
            timeout: SOLVER_PROBE_TIMEOUT_MS,
          });
        } catch (e) {
          // A solver mid-challenge stops answering for ~35s
          if (isTimeoutError(e) && CloudflareSolver.isSolving(solver.url))
            busy++;
          else throw e;
        }
      })
    );
    const failures: string[] = [];
    probes.forEach((probe, i) => {
      if (probe.status === 'rejected') {
        const solver = solvers[i];
        const err = probe.reason;
        const msg = errorText(err);
        let host = '';
        try {
          host = new URL(solver.url).hostname;
        } catch {
          // Malformed URL: the raw error says so
        }
        failures.push(
          sanitize(
            `'${solver.name || solver.url}' (${solver.url}): ${connectionHint(
              msg,
              host
            )}. ${msg}`
          )
        );
      }
    });

    if (!failures.length) {
      return {
        status: 'ok',
        message: `${solvers.length}/${solvers.length} solver${
          solvers.length === 1 ? '' : 's'
        } reachable${busy ? ` (${busy} busy solving a challenge)` : ''}`,
      };
    }
    return {
      status: failures.length === solvers.length ? 'error' : 'warning',
      message: failures.join('; '),
    };
  },
};

// Missing-flagged configs still sync (CollectionSyncService filters only filtered_hub),
// so they still require the solver — no missing exclusion here.
export const flareSolverrRequiredCheck: HealthCheck = {
  id: 'flaresolverr-required',
  name: 'Cloudflare Solver',

  run: async () => {
    const { main, plex } = getSettings();
    const usesFlixPatrol = (plex.collectionConfigs ?? []).some(
      (c) =>
        c.type === 'networks' ||
        (c.sources ?? []).some((s) => s.type === 'networks')
    );
    if (!usesFlixPatrol) return { status: 'skipped' };

    if (!main.cloudflareSolvers?.some((s) => s?.url)) {
      return {
        status: 'error',
        message:
          'Networks Top 10 collections fetch from FlixPatrol, which sits behind a Cloudflare challenge the built-in browser cannot reliably pass. Install FlareSolverr, Byparr, or Trawl and add it as a Cloudflare solver in Settings > Sources.',
      };
    }

    const blockedAt = CloudflareSolver.getLastBlocked('flixpatrol.com');
    const hoursAgo = blockedAt ? (Date.now() - blockedAt) / 3600000 : Infinity;
    if (hoursAgo < 24) {
      return {
        status: 'error',
        message: `Cloudflare stopped your solvers loading FlixPatrol ${
          hoursAgo < 1
            ? `${Math.round(hoursAgo * 60)}m`
            : `${Math.round(hoursAgo)}h`
        } ago. This can come and go, so the next sync may work. Adding another solver in Settings > Sources can help: try Trawl at the top of the list, and keep the solver images up to date. If every sync fails, Cloudflare may be challenging your server's IP address, even if the site opens fine in your browser, so try the solvers through a VPN. MDBList lists are an alternative to Networks Top 10.`,
      };
    }

    return { status: 'ok', message: 'Solver configured' };
  },
};

export const letterboxdChallengeCheck: HealthCheck = {
  id: 'letterboxd-cloudflare',
  name: 'Letterboxd Cloudflare',

  run: async () => {
    const { main } = getSettings();
    if (!(main.letterboxdUsePlainHttp ?? true)) return { status: 'skipped' };

    const lastChallenge = LetterboxdHttpClient.getLastChallengeDetected();
    if (!lastChallenge) return { status: 'ok' };

    const hoursAgo = (Date.now() - lastChallenge.getTime()) / 3600000;
    if (hoursAgo > 8) return { status: 'ok' };

    const label =
      hoursAgo < 1
        ? `${Math.round(hoursAgo * 60)}m ago`
        : `${Math.round(hoursAgo)}h ago`;
    const hasSolvers = main.cloudflareSolvers?.some((s) => s?.url);
    return {
      status: 'warning',
      message: hasSolvers
        ? `Letterboxd was blocked by Cloudflare ${label}. Enable "Use Cloudflare Solver for Letterboxd" in Settings > Sources to use your configured solvers.`
        : `Letterboxd was blocked by Cloudflare ${label}. Enable "Use Cloudflare Solver for Letterboxd" in Settings > Sources. Install FlareSolverr, Byparr, or Trawl, or leave unconfigured for built-in browser automation.`,
    };
  },
};

export const seerrPlaceholderPatternsCheck: HealthCheck = {
  id: 'seerr-placeholder-patterns',
  name: 'Seerr Placeholder Patterns',

  run: async () => {
    const { overseerr, plex } = getSettings();
    if (!overseerr?.hostname || !overseerr?.apiKey)
      return { status: 'skipped' };

    const hasPlaceholders = (plex.collectionConfigs ?? []).some((c) =>
      placeholdersEnabled(c)
    );
    if (!hasPlaceholders) return { status: 'skipped' };

    // Seerr's own axios timeout is 30s, longer than the registry's 8s check
    // window, so a slow instance must resolve to null here rather than let
    // the registry's own timeout turn this courtesy check into an error.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result: Awaited<ReturnType<typeof probeSeerrIgnorePatterns>>;
    try {
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 8_000);
      });
      result = await Promise.race([
        probeSeerrIgnorePatterns(overseerr).catch(() => null),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (!result) return { status: 'skipped' };

    if (!result.supported) {
      if (!overseerr.keepPlaceholderIgnorePatterns)
        return { status: 'skipped' };
      return {
        status: 'warning',
        message:
          "Agregarr uses Seerr's Ignored Path Patterns setting to keep placeholder files out of availability. This Seerr build doesn't have that setting yet. It's in seerr-team/seerr#2606, and rubeanie/seerr:ignore-media-regex ships it.",
      };
    }

    if (result.missing.length > 0) {
      return {
        status: 'warning',
        message: overseerr.keepPlaceholderIgnorePatterns
          ? `Seerr rejected one or more of Agregarr's placeholder patterns: ${result.missing.join(
              ', '
            )}. Check Seerr's log for the reason.`
          : "Seerr supports Ignored Path Patterns but the two Agregarr placeholder patterns aren't set. Tick 'Keep placeholder ignore patterns in Seerr' in the Seerr settings, or add them by hand.",
      };
    }

    return { status: 'ok' };
  },
};

const connectionMaintainerrCheck: HealthCheck = {
  id: 'connection:maintainerr',
  name: 'Maintainerr Connection',

  run: async () => {
    const maintainerr = getSettings().maintainerr;
    if (!maintainerr?.hostname || !maintainerr?.apiKey) {
      return { status: 'skipped' };
    }

    try {
      const protocol = maintainerr.useSsl ? 'https' : 'http';
      const port = maintainerr.port ? `:${maintainerr.port}` : '';
      const urlBase = maintainerr.urlBase ?? '';
      const baseURL = `${protocol}://${maintainerr.hostname}${port}${urlBase}`;
      const res = await axios.get(`${baseURL}/api/collections`, {
        headers: { 'X-Api-Key': maintainerr.apiKey },
        timeout: 5000,
      });
      if (!Array.isArray(res.data)) {
        return {
          status: 'warning',
          message: sanitize('Unexpected response from Maintainerr API'),
        };
      }
      return { status: 'ok' };
    } catch (err) {
      const msg = errorText(err);
      return {
        status: 'error',
        message: sanitize(
          `${connectionHint(msg, maintainerr.hostname)}. ${msg}`
        ),
      };
    }
  },
};

export const orphanedCollectionKeysCheck: HealthCheck = {
  id: 'orphaned-collection-keys',
  name: 'Orphaned Collection Keys',

  run: async () => {
    const settings = getSettings();
    const configs = settings.plex.collectionConfigs ?? [];

    interface KeyEntry {
      key: string;
      configName: string;
    }

    const entries: KeyEntry[] = [];
    for (const config of configs) {
      if (config.missing) continue;
      if (
        !config.isActive &&
        config.timeRestriction?.removeFromPlexWhenInactive
      )
        continue;
      if (config.collectionRatingKey) {
        entries.push({
          key: String(config.collectionRatingKey),
          configName: config.name || `config ${config.id}`,
        });
      }
      if (config.collectionRatingKeys) {
        for (const k of Object.values(config.collectionRatingKeys)) {
          if (k != null) {
            entries.push({
              key: String(k),
              configName: config.name || `config ${config.id}`,
            });
          }
        }
      }
    }

    if (!entries.length) return { status: 'skipped' };

    const admin = await getAdminUser();
    if (!admin?.plexToken) {
      return { status: 'error', message: 'No Plex admin user configured' };
    }

    const plex = new PlexAPI({ plexToken: admin.plexToken });
    const orphaned: string[] = [];

    for (const entry of entries) {
      const result: PlexMetadataSafeResult = await plex.getMetadataSafe(
        entry.key
      );
      if (result.status === 'error') {
        return {
          status: 'error',
          message: 'Plex unreachable — orphan status not assessed',
        };
      }
      const state = classifyCollectionKey(result);
      if (state === 'absent' || state === 'not-a-collection') {
        orphaned.push(entry.configName);
      }
    }

    if (!orphaned.length) return { status: 'ok' };

    const unique = [...new Set(orphaned)];
    const names = unique.slice(0, 5);
    const suffix = unique.length > 5 ? ` and ${unique.length - 5} more` : '';
    return {
      status: 'warning',
      message: `Deleted in Plex: ${names.join(', ')}${suffix}. Next sync puts ${
        unique.length === 1 ? 'it' : 'them'
      } back. If that was on purpose, delete ${
        unique.length === 1 ? 'it' : 'them'
      } in All Collections too.`,
    };
  },
};

export const plexLibrariesCheck: HealthCheck = {
  id: 'plex-libraries',
  name: 'Plex Libraries',

  run: async () => {
    const settings = getSettings();
    if (!settings.plex.ip) return { status: 'skipped' };

    const admin = await getAdminUser();
    if (!admin?.plexToken) return { status: 'skipped' };

    let configuredLibIds: string[];
    let collectionLibIds: string[];
    let overlayLibIds: string[];
    try {
      const repo = getRepository(OverlayLibraryConfig);
      const configs = await repo.find();
      collectionLibIds = (settings.plex.collectionConfigs ?? [])
        .filter((c) => !c.missing)
        .map((c) => String(c.libraryId));
      overlayLibIds = configs.map((c) => String(c.libraryId));
      configuredLibIds = [...new Set([...collectionLibIds, ...overlayLibIds])];
    } catch (err) {
      return {
        status: 'warning',
        message: sanitize(
          `Could not query overlay configs: ${
            err instanceof Error ? err.message : String(err)
          }`
        ),
      };
    }

    if (!configuredLibIds.length) return { status: 'ok' };

    try {
      const plex = new PlexAPI({ plexToken: admin.plexToken });
      const libs = await plex.getLibraries();
      const plexIds = new Set(libs.map((l) => String(l.key)));
      const missing = configuredLibIds.filter((id) => !plexIds.has(id));

      if (!missing.length) return { status: 'ok' };
      const fixes = [
        missing.some((id) => overlayLibIds.includes(id)) &&
          'remove the overlay settings in Posters > Poster Overlays > Library Configuration',
        missing.some((id) => collectionLibIds.includes(id)) &&
          'delete the collections in All Collections',
      ].filter(Boolean);
      return {
        status: 'warning',
        message: `Library ID${missing.length === 1 ? '' : 's'} ${missing.join(
          ', '
        )} ${
          missing.length === 1 ? 'is' : 'are'
        } gone from Plex. If you deleted ${
          missing.length === 1 ? 'it' : 'them'
        }, ${fixes.join(' and ')}.`,
      };
    } catch (err) {
      return {
        status: 'warning',
        message: sanitize(
          `Could not verify Plex libraries: ${
            err instanceof Error ? err.message : String(err)
          }`
        ),
      };
    }
  },
};

const overlayTemplateRefsCheck: HealthCheck = {
  id: 'overlay-template-refs',
  name: 'Overlay Templates',

  run: async () => {
    let configs: OverlayLibraryConfig[];
    let templates: OverlayTemplate[];
    try {
      configs = await getRepository(OverlayLibraryConfig).find();
      templates = await getRepository(OverlayTemplate).find();
    } catch (err) {
      return {
        status: 'warning',
        message: sanitize(
          `Could not query overlay data: ${
            err instanceof Error ? err.message : String(err)
          }`
        ),
      };
    }

    if (!configs.length) return { status: 'skipped' };

    const templateIds = new Set(templates.map((t) => t.id));
    const broken: string[] = [];

    for (const config of configs) {
      for (const overlay of config.enabledOverlays ?? []) {
        if (overlay.enabled && !templateIds.has(overlay.templateId)) {
          broken.push(
            `library "${config.libraryName}" references missing template #${overlay.templateId}`
          );
        }
      }
    }

    if (!broken.length) return { status: 'ok' };
    const display = broken.slice(0, 3);
    const suffix = broken.length > 3 ? ` (+${broken.length - 3} more)` : '';
    return {
      status: 'warning',
      message: sanitize(`${display.join('; ')}${suffix}`),
    };
  },
};

const appdataWritableCheck: HealthCheck = {
  id: 'appdata-writable',
  name: 'Data Directory',

  run: async () => {
    const base = appDataPath();
    const dirs = [
      { path: base, label: 'config root' },
      { path: path.join(base, 'db'), label: 'db' },
    ];
    const issues: string[] = [];

    for (const dir of dirs) {
      try {
        accessSync(dir.path, constants.W_OK);
      } catch {
        issues.push(dir.label);
      }
    }

    if (!issues.length) {
      const probe = path.join(base, `.health-probe-${process.pid}`);
      try {
        writeFileSync(probe, 'ok');
        unlinkSync(probe);
      } catch {
        issues.push('config root (write test failed)');
      }
    }

    if (!issues.length) return { status: 'ok' };
    return {
      status: 'error',
      message: sanitize(
        `Cannot write to: ${issues.join(
          ', '
        )}. Check container volume mounts and permissions (PUID/PGID).`
      ),
    };
  },
};

const timezoneConfigurationCheck: HealthCheck = {
  id: 'timezone-configuration',
  name: 'Timezone',

  run: async () => {
    const tz = process.env.TZ;

    if (tz) {
      try {
        new NativeDateTimeFormat(undefined, { timeZone: tz });
      } catch {
        return {
          status: 'error',
          message: `TZ environment variable "${tz}" is not a valid timezone. Use a value like "America/New_York" or "Australia/Sydney".`,
        };
      }
    }

    const settings = getSettings();
    const hasSonarr = settings.sonarr.some((s) => s.syncEnabled !== false);
    if (!hasSonarr) return { status: 'ok' };

    if (!tz || tz === 'UTC') {
      return {
        status: 'warning',
        message:
          'Server timezone is UTC with active Sonarr integration. Air-date day boundaries may differ by one day. Set TZ in your container environment.',
      };
    }

    return { status: 'ok' };
  },
};

export const jobFreshnessCheck: HealthCheck = {
  id: 'job-freshness',
  name: 'Job Health',

  run: async () => {
    const { getJobRuns } = await import('@server/job/schedule');
    const settings = getSettings();
    const hasCollections = (settings.plex.collectionConfigs ?? []).length > 0;
    if (!hasCollections) return { status: 'skipped' };

    const issues: string[] = [];
    const criticalJobs: { id: string; label: string; maxAgeHours: number }[] = [
      {
        id: 'plex-collections-sync',
        label: 'Collections Sync',
        maxAgeHours: 24,
      },
      {
        id: 'plex-collections-quick-sync',
        label: 'Quick Sync',
        maxAgeHours: 2,
      },
    ];

    for (const job of criticalJobs) {
      const runs = getJobRuns(job.id as Parameters<typeof getJobRuns>[0]);
      const inProgress = runs.find((r) => r.outcome === 'running');

      if (inProgress) {
        const runningHours =
          (Date.now() - new Date(inProgress.startedAt).getTime()) /
          (1000 * 60 * 60);
        if (runningHours > job.maxAgeHours) {
          issues.push(
            `${job.label}: still running after ${Math.round(runningHours)}h`
          );
          continue;
        }
      }

      // Skip 'skipped' runs (contention) when hunting for the last real outcome.
      const last = runs.find(
        (r) => r.outcome === 'success' || r.outcome === 'error'
      );
      if (!last) continue;

      if (last.outcome === 'error') {
        const err = last.error ? `: ${last.error.slice(0, 80)}` : '';
        issues.push(
          `${job.label}: last run failed. Full error in Settings > Logs${err}`
        );
        continue;
      }
      if (last.outcome === 'success' && last.finishedAt) {
        const ageMs = Date.now() - new Date(last.finishedAt).getTime();
        const ageHours = ageMs / (1000 * 60 * 60);
        if (ageHours > job.maxAgeHours) {
          issues.push(
            `${job.label}: last succeeded ${Math.round(
              ageHours
            )}h ago, expected every ${
              job.maxAgeHours
            }h. Check the schedule in Settings > Jobs`
          );
        }
      }
    }

    if (!issues.length) return { status: 'ok' };
    return {
      status: 'warning',
      message: sanitize(issues.join('; ')),
    };
  },
};

export const placeholderRootVolumeCheck: HealthCheck = {
  id: 'placeholder-root-volume',
  name: 'Placeholder Folders',

  run: async () => {
    const { main } = getSettings();
    const roots = new Set(
      [
        ...Object.values(main.placeholderMovieRootFolders ?? {}),
        ...Object.values(main.placeholderTVRootFolders ?? {}),
      ].filter(Boolean)
    );
    if (!roots.size) return { status: 'skipped' };

    const bad: string[] = [];
    for (const r of roots) {
      if (await isOnContainerRootFs(r)) bad.push(r);
    }
    if (!bad.length) return { status: 'ok' };
    return {
      status: 'warning',
      message: sanitize(
        `Not on a mounted volume, placeholders are written inside the container image: ${bad.join(
          ', '
        )}. Mount these folders into the container.`
      ),
    };
  },
};

// --- Registry ---

const checks: HealthCheck[] = [
  connectionPlexCheck,
  plexVersionCheck,
  buildConnectionArrCheck('sonarr'),
  buildConnectionArrCheck('radarr'),
  connectionTmdbCheck,
  connectionRatingsProxyCheck,
  connectionFlareSolverrCheck,
  flareSolverrRequiredCheck,
  letterboxdChallengeCheck,
  connectionMaintainerrCheck,
  seerrPlaceholderPatternsCheck,
  orphanedCollectionKeysCheck,
  plexLibrariesCheck,
  overlayTemplateRefsCheck,
  appdataWritableCheck,
  placeholderRootVolumeCheck,
  timezoneConfigurationCheck,
  jobFreshnessCheck,
];

// --- Runner ---

export async function runHealthChecks(): Promise<void> {
  if (running) return;
  running = true;

  try {
    const settings = getSettings();
    // Orphan check gets scaled timeout (H3)
    const configs = settings.plex.collectionConfigs ?? [];
    let orphanKeyCount = 0;
    for (const c of configs) {
      if (c.missing) continue;
      if (c.collectionRatingKey) orphanKeyCount++;
      if (c.collectionRatingKeys) {
        orphanKeyCount += Object.values(c.collectionRatingKeys).filter(
          Boolean
        ).length;
      }
    }
    const orphanTimeout = Math.max(30_000, orphanKeyCount * 500);

    const settled = await Promise.allSettled(
      checks.map(async (check) => {
        const start = Date.now();
        const timeout =
          check.id === 'orphaned-collection-keys'
            ? orphanTimeout
            : check.id === 'connection:ratings-proxy' ||
              check.id === 'connection:flaresolverr'
            ? SLOW_PROBE_CHECK_TIMEOUT_MS
            : CHECK_TIMEOUT_MS;
        try {
          const result = await withTimeout(check.run(), timeout);

          // Transient-tolerance: external checks get warning on first failure, error on consecutive
          if (result.status === 'error' && check.id.startsWith('connection:')) {
            const count = (failureCounts.get(check.id) ?? 0) + 1;
            failureCounts.set(check.id, count);
            const r: HealthCheckResult = {
              id: check.id,
              name: check.name,
              status: count >= 2 ? 'error' : 'warning',
              message: result.message,

              durationMs: Date.now() - start,
              checkedAt: new Date().toISOString(),
            };
            results.set(check.id, r);
          } else {
            if (result.status === 'ok') failureCounts.delete(check.id);
            const r: HealthCheckResult = {
              id: check.id,
              name: check.name,
              status: result.status,
              message: result.message,

              durationMs: Date.now() - start,
              checkedAt: new Date().toISOString(),
            };
            results.set(check.id, r);
          }
        } catch (err) {
          const count = (failureCounts.get(check.id) ?? 0) + 1;
          failureCounts.set(check.id, count);
          results.set(check.id, {
            id: check.id,
            name: check.name,
            status:
              check.id.startsWith('connection:') && count < 2
                ? 'warning'
                : 'error',
            message: sanitize(err instanceof Error ? err.message : String(err)),
            durationMs: Date.now() - start,
            checkedAt: new Date().toISOString(),
          });
        }
      })
    );

    // Log any rejected promises (shouldn't happen, but defensive)
    for (const s of settled) {
      if (s.status === 'rejected') {
        logger.warn(`Health check promise rejected: ${s.reason}`, {
          label: 'HealthCheck',
        });
      }
    }

    lastRunAt = new Date().toISOString();
  } finally {
    running = false;
  }
}

export function getHealthStatus(): HealthStatusResponse {
  const settings = getSettings();
  const { main } = settings;

  if (main.healthChecksEnabled === false) {
    if (results.size > 0) results.clear();
    return { status: 'disabled', checkedAt: null, checks: [] };
  }

  if (!lastRunAt) {
    return { status: 'unknown', checkedAt: null, checks: [] };
  }

  const silenced = new Set(main.silencedHealthChecks ?? []);

  const checkResults = checks.map((check) => {
    const r = results.get(check.id);
    return {
      id: check.id,
      name: check.name,
      status: (r?.status ?? 'skipped') as HealthCheckStatus,
      message: r?.message,
      durationMs: r?.durationMs ?? 0,
      checkedAt: r?.checkedAt ?? lastRunAt ?? '',
      silenced: silenced.has(check.id),
    };
  });

  const nonSilenced = checkResults.filter((c) => !c.silenced);
  let overallStatus: HealthStatusResponse['status'] = 'ok';
  for (const c of nonSilenced) {
    if (c.status === 'error') {
      overallStatus = 'error';
      break;
    }
    if (c.status === 'warning') overallStatus = 'warning';
  }

  return { status: overallStatus, checkedAt: lastRunAt, checks: checkResults };
}

export function getCheckIds(): string[] {
  return checks.map((c) => c.id);
}
