// A YouTube video's audio as an MP3, with yt-dlp (https://github.com/yt-dlp/yt-dlp),
// which needs ffmpeg to convert. Both are installed separately: brew install yt-dlp ffmpeg.
import { execFile } from 'child_process';
import { mkdtemp, readdir, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

// Only YouTube video links: the URL is handed to a program, so nothing else gets through.
export function isYouTubeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && YOUTUBE_HOSTS.has(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export const INSTALL_HINT = 'YouTube downloads need yt-dlp and ffmpeg on this computer: brew install yt-dlp ffmpeg';
const MAX_SIZE = '100M';
const MAX_BYTES = 100 * 1024 * 1024; // the most a track upload takes
const TIMEOUT_MS = 10 * 60 * 1000;

// Resolves to { title, mp3 }. Errors say what went wrong in a sentence for the page.
export async function downloadAudio(url) {
  if (!isYouTubeUrl(url)) throw Object.assign(new Error('Not a YouTube link'), { status: 400 });
  const dir = await mkdtemp(join(tmpdir(), 'openfaba-youtube-'));
  try {
    const args = [
      '--ignore-config', // a yt-dlp config on this computer can't change what comes out
      '--no-playlist', // a video in a playlist: just that video
      '--playlist-items',
      '1', // a playlist link: its first video, never the whole list
      '--extract-audio',
      '--audio-format',
      'mp3',
      '--max-filesize',
      MAX_SIZE,
      '--no-progress',
      '--output',
      join(dir, '%(title)s.%(ext)s'),
      '--', // the URL can never be read as an option
      url,
    ];
    await new Promise((resolve, reject) => {
      execFile('yt-dlp', args, { timeout: TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 }, (error, _stdout, stderr) => {
        if (!error) return resolve();
        if (error.code === 'ENOENT' || /(ffmpeg|ffprobe)[^\n]*not found/i.test(stderr ?? '')) {
          return reject(Object.assign(new Error(INSTALL_HINT), { status: 501 }));
        }
        if (error.killed) {
          return reject(Object.assign(new Error(`The download took over ${TIMEOUT_MS / 60000} minutes and was stopped`), { status: 504 }));
        }
        const reason = (stderr ?? '').split('\n').find((line) => line.startsWith('ERROR:'));
        reject(Object.assign(new Error(reason?.replace(/^ERROR:\s*/, '') || 'The download failed'), { status: 502 }));
      });
    });
    const file = (await readdir(dir)).find((name) => name.toLowerCase().endsWith('.mp3'));
    if (!file) throw Object.assign(new Error(`No MP3 came out: the video may be over ${MAX_SIZE}B`), { status: 502 });
    const mp3 = await readFile(join(dir, file));
    if (mp3.length > MAX_BYTES) throw Object.assign(new Error(`The MP3 is over ${MAX_SIZE}B, too big for a track`), { status: 413 });
    return { title: file.slice(0, -'.mp3'.length), mp3 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
