import useSWR from 'swr';

const useSyncRunning = (): boolean => {
  const { data } = useSWR<{ running: boolean; busy?: boolean }>(
    '/api/v1/collections/sync/status',
    {
      refreshInterval: (latest) =>
        latest?.busy ?? latest?.running ? 1000 : 5000,
    }
  );
  return !!(data?.busy ?? data?.running);
};

export default useSyncRunning;
