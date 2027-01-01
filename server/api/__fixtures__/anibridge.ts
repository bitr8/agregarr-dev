// Keep fixture IDs outside the range used by individual lookup tests.
export function mappingRelease(rows: Record<string, unknown>) {
  const release = { ...rows };
  for (let id = 900000; id < 905000; id++) {
    const target = { [`tmdb_movie:${id}`]: { '1': '1' } };
    release[`anilist:${id}`] = target;
    release[`mal:${id}`] = target;
  }
  return release;
}
