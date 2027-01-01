export interface PreviewPostersResult {
  posterUrls: string[];
  totalItems: number;
}

export const fetchPreviewPosters = async (
  url: string,
  fetchImpl: typeof fetch = fetch
): Promise<PreviewPostersResult> => {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const data = await response.json();
  return {
    posterUrls: data.posterUrls || [],
    totalItems: data.totalItems ?? data.posterUrls?.length ?? 0,
  };
};

export const shouldShowPreviewLoading = (opts: {
  isPreviewSelected: boolean;
  settled?: boolean;
  isLoading: boolean;
  posterUrlCount: number;
}): boolean =>
  opts.isPreviewSelected &&
  (opts.isLoading || (!opts.settled && opts.posterUrlCount === 0));
