import { spawnSync } from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('./youtubeCookies', () => ({
  getYoutubeCookiesState: () => 'missing',
  youtubeCookiesPath: () => '/cfg/youtube-cookies.txt',
}));

import {
  downloadWithYtDlp,
  partialFilePattern,
  removePartialFiles,
} from './trailerDownload';

const dir = mkdtempSync(path.join(tmpdir(), 'ytdlp-deadline-'));
const pidFile = path.join(dir, 'pids');

const script = (name: string, body: string): string => {
  const file = path.join(dir, name);
  const parse =
    'o=; prev=; for a in "$@"; do [ "$prev" = "-o" ] && o=$a; prev=$a; done';
  writeFileSync(file, `#!/bin/sh\n${parse}\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return (
      stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z'
    );
  } catch {
    return true;
  }
};

const hasSetsid = spawnSync('setsid', ['--version']).error === undefined;
const escapedPidFile = path.join(dir, 'escaped-pid');

afterAll(() => {
  delete process.env.YT_DLP_PATH;
  if (existsSync(pidFile)) {
    for (const pid of readFileSync(pidFile, 'utf8').split(/\s+/)) {
      if (pid) {
        try {
          process.kill(Number(pid), 'SIGKILL');
        } catch {
          // already gone
        }
      }
    }
  }
  if (existsSync(escapedPidFile)) {
    try {
      process.kill(Number(readFileSync(escapedPidFile, 'utf8')), 'SIGKILL');
    } catch {
      // already gone
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

describe('downloadWithYtDlp deadline (real processes)', () => {
  it('kills a hung yt-dlp and its children, and removes partial files', async () => {
    const out = path.join(dir, 'Hang_trailer.mp4');
    const part = path.join(dir, 'Hang_trailer.f137.mp4.part');
    process.env.YT_DLP_PATH = script(
      'hang',
      `: > "\${o%.mp4}.f137.mp4.part"
sleep 1000 &
echo "$$ $!" > "${pidFile}"
sleep 1000`
    );

    await expect(downloadWithYtDlp('https://x', out, 210, 500)).rejects.toThrow(
      /timed out after/
    );

    expect(existsSync(part)).toBe(false);
    const pids = readFileSync(pidFile, 'utf8').trim().split(/\s+/).map(Number);
    expect(pids).toHaveLength(2);
    const deadline = Date.now() + 2000;
    while (pids.some(isAlive) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(pids.map(isAlive)).toEqual([false, false]);
  }, 8000);

  it('rejects when yt-dlp exits 0 without writing the file', async () => {
    process.env.YT_DLP_PATH = script(
      'silent',
      'echo "[download] File is larger than max-filesize (600M > 500M). Aborting."'
    );
    await expect(
      downloadWithYtDlp('https://x', path.join(dir, 'Silent.mp4'))
    ).rejects.toThrow(/wrote no file/);
  });

  it('resolves when the file is written', async () => {
    const out = path.join(dir, 'Ok.mp4');
    process.env.YT_DLP_PATH = script('ok', 'echo data > "$o"');
    await expect(downloadWithYtDlp('https://x', out)).resolves.toBeUndefined();
    expect(existsSync(out)).toBe(true);
  });
});

describe('deadline when a descendant escapes the process group', () => {
  it.skipIf(!hasSetsid)(
    'still rejects without waiting for close',
    async () => {
      process.env.YT_DLP_PATH = script(
        'escape',
        `setsid sleep 1000 &
echo $! > "${escapedPidFile}"
sleep 1000`
      );
      const started = Date.now();
      await expect(
        downloadWithYtDlp('https://x', path.join(dir, 'Esc.mp4'), 210, 500)
      ).rejects.toThrow(/timed out after/);
      expect(Date.now() - started).toBeLessThan(4000);
    },
    8000
  );
});

describe('partial file cleanup', () => {
  it('matches only yt-dlp artefacts of the stem', async () => {
    const d = mkdtempSync(path.join(dir, 'clean-'));
    const out = path.join(d, 'Alpha_trailer.mp4');
    const doomed = [
      'Alpha_trailer.mp4.part',
      'Alpha_trailer.mp4.ytdl',
      'Alpha_trailer.temp.mp4',
      'Alpha_trailer.f137.mp4.part',
      'Alpha_trailer.f251-drc.webm.part-Frag3.part',
    ];
    // yt-dlp only renames a finished file onto the output path
    const kept = [
      'Alpha_trailer.mp4',
      'Alpha_trailer.Part_II_trailer.mp4',
      'Alpha_trailer.foo_2021_trailer.mp4',
      'Alpha_trailer.f137-cut_2021_trailer.mp4',
      'Alpha_trailer.f137.mp4_2021_trailer.mp4',
      'Beta_trailer.mp4',
    ];
    for (const n of [...doomed, ...kept]) writeFileSync(path.join(d, n), 'x');
    await removePartialFiles(out);
    for (const n of doomed) expect(existsSync(path.join(d, n))).toBe(false);
    for (const n of kept) expect(existsSync(path.join(d, n))).toBe(true);
    expect(partialFilePattern('a.b').test('aXb.mp4')).toBe(false);
  });
});
