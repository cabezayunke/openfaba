import { jest } from '@jest/globals';
import { writeFileSync } from 'fs';

// A fake yt-dlp: each test decides what it does with the arguments it gets.
const ytDlp = { run: () => {} };
const execFile = jest.fn((command, args, options, callback) => ytDlp.run(command, args, options, callback));
jest.unstable_mockModule('child_process', () => ({ execFile }));

const { isYouTubeUrl } = await import('../helpers/youtube.js');
const { default: request } = await import('supertest');
const { app } = await import('../server.js');

const download = (url) => request(app).post('/api/youtube').set('Host', 'localhost:3333').send({ url });
const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x44, 1, 2, 3]);
const outputOf = (args) => args[args.indexOf('--output') + 1];

beforeEach(() => execFile.mockClear());

describe('isYouTubeUrl', () => {
  it.each(['https://www.youtube.com/watch?v=abc', 'https://youtu.be/abc', 'https://m.youtube.com/watch?v=abc', 'https://music.youtube.com/watch?v=abc'])(
    'accepts %s',
    (url) => expect(isYouTubeUrl(url)).toBe(true),
  );

  it.each([
    'http://www.youtube.com/watch?v=abc',
    'https://youtube.com.evil.example/watch?v=abc',
    'https://evil.example/?u=youtube.com',
    'https://me@youtube.com/watch?v=abc',
    'file:///etc/passwd',
    '--exec=rm',
    'not a url',
    undefined,
  ])('refuses %p', (url) => expect(isYouTubeUrl(url)).toBe(false));
});

describe('POST /api/youtube', () => {
  it("answers the video's audio as an MP3, titled after the video", async () => {
    ytDlp.run = (_command, args, _options, callback) => {
      writeFileSync(outputOf(args).replace('%(title)s.%(ext)s', 'Canción de cuna.mp3'), MP3);
      callback(null, '', '');
    };

    const res = await download('https://youtu.be/abc');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(decodeURIComponent(res.headers['x-track-title'])).toBe('Canción de cuna');
    expect(Buffer.from(res.body)).toEqual(MP3);
    const [command, args] = execFile.mock.calls[0];
    expect(command).toBe('yt-dlp');
    expect(args.slice(-2)).toEqual(['--', 'https://youtu.be/abc']); // never read as an option
    expect(args).toEqual(expect.arrayContaining(['--ignore-config', '--no-playlist', '--extract-audio', 'mp3']));
    expect(args[args.indexOf('--playlist-items') + 1]).toBe('1'); // a playlist link: one video, not all
  });

  it('refuses anything but a YouTube link, without running yt-dlp', async () => {
    const res = await download('https://evil.example/a.mp3');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Not a YouTube link' });
    expect(execFile).not.toHaveBeenCalled();
  });

  it.each([
    ['yt-dlp is not installed', Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' }), ''],
    ['ffmpeg is not installed', new Error('exit 1'), 'ERROR: Postprocessing: ffprobe and ffmpeg not found'],
  ])('says how to install the tools when %s', async (_, error, stderr) => {
    ytDlp.run = (_command, _args, _options, callback) => callback(error, '', stderr);

    const res = await download('https://youtu.be/abc');

    expect(res.status).toBe(501);
    expect(res.body).toEqual({ error: 'YouTube downloads need yt-dlp and ffmpeg on this computer: brew install yt-dlp ffmpeg' });
  });

  it('is not fooled by a warning that merely mentions ffmpeg', async () => {
    ytDlp.run = (_command, _args, _options, callback) =>
      callback(new Error('exit 1'), '', 'WARNING: ffmpeg is older than recommended\nERROR: [youtube] abc: Private video\n');

    const res = await download('https://youtu.be/abc');

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: '[youtube] abc: Private video' });
  });

  it('says when a download took too long and was stopped', async () => {
    ytDlp.run = (_command, _args, _options, callback) => callback(Object.assign(new Error('killed'), { killed: true }), '', '');

    const res = await download('https://youtu.be/abc');

    expect(res.status).toBe(504);
    expect(res.body).toEqual({ error: 'The download took over 10 minutes and was stopped' });
  });

  it("passes on yt-dlp's reason when a video can't be downloaded", async () => {
    ytDlp.run = (_command, _args, _options, callback) =>
      callback(new Error('exit 1'), '', 'WARNING: something\nERROR: [youtube] abc: Video unavailable\n');

    const res = await download('https://youtu.be/abc');

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: '[youtube] abc: Video unavailable' });
  });

  it('refuses an MP3 too big to be a track', async () => {
    ytDlp.run = (_command, args, _options, callback) => {
      writeFileSync(outputOf(args).replace('%(title)s.%(ext)s', 'Long.mp3'), Buffer.alloc(100 * 1024 * 1024 + 1));
      callback(null, '', '');
    };

    const res = await download('https://youtu.be/abc');

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'The MP3 is over 100MB, too big for a track' });
  });

  it('says when no MP3 came out, e.g. a video over the size limit', async () => {
    ytDlp.run = (_command, _args, _options, callback) => callback(null, '', '');

    const res = await download('https://youtu.be/abc');

    expect(res.status).toBe(502);
    expect(res.body.error).toBe('No MP3 came out: the video may be over 100MB');
  });
});
