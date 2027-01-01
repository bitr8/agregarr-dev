export function extractImdbListTitle(html: string): string | null {
  let title: string | undefined;

  const nextData = html.match(
    /<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s
  );
  if (nextData) {
    try {
      const data = JSON.parse(nextData[1])?.props?.pageProps?.mainColumnData;
      title = [data?.list?.name, data?.predefinedList?.name]
        .map((name) => (typeof name === 'string' ? name : name?.originalText))
        .find(Boolean);
    } catch {
      // fall back to the page title
    }
  }

  if (!title) {
    const pageTitle = html
      .match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
      .replace(' - IMDb', '')
      .trim();
    if (pageTitle !== 'Private list') {
      title = pageTitle;
    }
  }

  if (!title) {
    return null;
  }

  return title
    .replace(/&lrm;/g, '')
    .replace(/&rlm;/g, '')
    .replace(/&bull;/g, '•')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&hellip;/g, '…')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}
