export type SetMediaType = 'movie' | 'show';
export type SetArtworkTarget = 'season' | 'episode';

export interface SetMember {
  key: string;
  templateId: number | null;
  name: string | null;
  stackOrder: number;
  mediaTypes: SetMediaType[];
  defaultEnabled: boolean;
  retired: boolean;
  edited: boolean;
}

export interface OverlaySetSummary {
  uuid: string;
  name: string;
  revision: number;
  origin: 'authored' | 'imported';
  shortId: string;
  members: SetMember[];
  memberCount: number;
  editedCount: number;
}

export interface ExportPrefillTemplate {
  templateId: number;
  mediaTypes: SetMediaType[];
  stackOrder: number;
  defaultEnabled: boolean;
}

export interface ExportPrefill {
  templates: ExportPrefillTemplate[];
  fonts: string[];
  set?: { name: string; nextRevision: number };
}

export interface ExportRequest {
  setUuid?: string;
  asNew?: boolean;
  name: string;
  members: {
    templateId: number;
    mediaTypes: SetMediaType[];
    defaultEnabled: boolean;
  }[];
}

export type ImportRowStatus =
  | 'new'
  | 'unchanged'
  | 'update'
  | 'edited'
  | 'retired';

export interface InspectRow {
  key: string;
  name: string;
  status: ImportRowStatus;
  templateId: number | null;
  currentName: string | null;
}

export type ImportDirection = 'new' | 'same' | 'newer' | 'older';

export interface InspectTemplateResult {
  kind: 'template';
}

export interface InspectSetResult {
  kind: 'set';
  manifestHash: string;
  set: { uuid: string; name: string; revision: number };
  installedRevision: number | null;
  direction: ImportDirection;
  rows: InspectRow[];
  missingFonts: string[];
  collections: { ref: string; name?: string }[];
  assetCount: number;
}

export type InspectResult = InspectTemplateResult | InspectSetResult;

export interface ImportChoices {
  skip: string[];
  replace: string[];
  copy: string[];
  allowOlder?: boolean;
  expectManifestHash: string;
}

export interface ImportResultRow {
  key: string;
  name: string;
  templateId: number | null;
  outcome: string;
}

export interface ImportResult {
  set: { uuid: string; name: string; revision: number };
  rows: ImportResultRow[];
  newOnReimport: boolean;
}

export interface ApplyOptions {
  disableOthers: boolean;
  addTargets: boolean;
}

export interface ApplyResponse {
  enabled: number;
  optInOff: number;
  othersTurnedOff: number;
  changed: boolean;
  needsTargets: SetArtworkTarget[];
  estimate: number;
}

export type RemoveRequest =
  | { mode: 'libraries'; libraryIds: string[] }
  | { mode: 'uninstall'; templates: 'keep' | 'delete' };

export interface RemoveResponse {
  removedFrom: { libraryId: string; count: number }[];
  deletedTemplates: number;
}

export class ApiError extends Error {
  code?: string;
  status: number;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const BASE = '/api/v1';

const parseError = async (
  response: Response,
  fallback: string
): Promise<ApiError> => {
  let body: { error?: string; message?: string; code?: string } = {};
  try {
    body = await response.json();
  } catch {
    // non-JSON error body
  }
  return new ApiError(
    response.status,
    body.error || body.message || fallback,
    body.code
  );
};

const requestJson = async <T>(
  path: string,
  init: RequestInit | undefined,
  fallback: string
): Promise<T> => {
  const response = await fetch(`${BASE}${path}`, init);
  if (!response.ok) {
    throw await parseError(response, fallback);
  }
  return (await response.json()) as T;
};

const postJson = <T>(path: string, body: unknown, fallback: string) =>
  requestJson<T>(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    fallback
  );

export const SETS_KEY = `${BASE}/overlay-sets`;

export const fetchSets = async (url: string): Promise<OverlaySetSummary[]> => {
  const data = await requestJson<{ sets: OverlaySetSummary[] }>(
    url.replace(BASE, ''),
    undefined,
    'Failed to load overlay sets'
  );
  return data.sets;
};

export const fetchExportPrefill = (
  templateIds: number[],
  setUuid?: string
): Promise<ExportPrefill> => {
  const params = new URLSearchParams({ templateIds: templateIds.join(',') });
  if (setUuid) params.set('setUuid', setUuid);
  return requestJson<ExportPrefill>(
    `/overlay-sets/export/prefill?${params.toString()}`,
    undefined,
    'Failed to load export defaults'
  );
};

export const exportSet = async (
  request: ExportRequest
): Promise<{ blob: Blob; fileName: string | null }> => {
  const response = await fetch(`${BASE}/overlay-sets/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw await parseError(response, 'Export failed');
  }
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return { blob: await response.blob(), fileName: match ? match[1] : null };
};

export const inspectFile = async (
  file: File,
  expectSetUuid?: string
): Promise<InspectResult> => {
  const form = new FormData();
  form.append('file', file);
  if (expectSetUuid) form.append('expectSetUuid', expectSetUuid);
  const response = await fetch(`${BASE}/uploads/overlay-set/inspect`, {
    method: 'POST',
    body: form,
  });
  if (!response.ok) {
    throw await parseError(response, 'Import failed');
  }
  return (await response.json()) as InspectResult;
};

export const importSetFile = async (
  file: File,
  choices: ImportChoices
): Promise<ImportResult> => {
  const form = new FormData();
  form.append('file', file);
  form.append('choices', JSON.stringify(choices));
  const response = await fetch(`${BASE}/uploads/overlay-set/import`, {
    method: 'POST',
    body: form,
  });
  if (!response.ok) {
    throw await parseError(response, 'Import failed');
  }
  return (await response.json()) as ImportResult;
};

const applyPath = (uuid: string, libraryId: string) =>
  `/overlay-sets/${encodeURIComponent(uuid)}/apply/${encodeURIComponent(
    libraryId
  )}`;

export const previewApply = (
  uuid: string,
  libraryId: string,
  options: ApplyOptions
): Promise<ApplyResponse> =>
  requestJson<ApplyResponse>(
    `${applyPath(uuid, libraryId)}/preview?disableOthers=${
      options.disableOthers ? 1 : 0
    }&addTargets=${options.addTargets ? 1 : 0}`,
    undefined,
    'Failed to preview apply'
  );

export const applySet = (
  uuid: string,
  libraryId: string,
  options: ApplyOptions
): Promise<ApplyResponse> =>
  postJson<ApplyResponse>(applyPath(uuid, libraryId), options, 'Apply failed');

export const removeSet = (
  uuid: string,
  request: RemoveRequest
): Promise<RemoveResponse> =>
  postJson<RemoveResponse>(
    `/overlay-sets/${encodeURIComponent(uuid)}/remove`,
    request,
    'Remove failed'
  );
