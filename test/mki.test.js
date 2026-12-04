import { decrypt, encrypt, readTitle, stripTags, toFabaTrack, trackTitle } from '../helpers/mki.js';

// A fake MP3: two MPEG frame headers' worth of audio bytes.
const AUDIO = Buffer.from([0xff, 0xfb, 0x90, 0x44, 0x00, 0x01, 0x02, 0x03, 0xff, 0xfb, 0x90, 0x44, 0xaa]);

// An ID3v2.4 tag with a title and padding, as a music app would write it.
const id3v2 = (payload) => {
  const body = Buffer.concat([Buffer.from(payload, 'latin1'), Buffer.alloc(20)]);
  return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, body.length]), body]);
};
const id3v1 = () => Buffer.concat([Buffer.from('TAG', 'latin1'), Buffer.alloc(125, 0x41)]);

describe('the cipher', () => {
  it('scrambles the first bytes of an ID3 tag the way the box expects', () => {
    // From a real track: decrypted, it starts with "ID3"; its first 4 encrypted bytes are these.
    expect(encrypt(Buffer.from('ID3\x03', 'latin1')).toString('hex')).toBe(
      [0x49, 0x44, 0x33, 0x03].map((b, i) => (((b << 3) | (b >> 5)) & 0xff) ^ [0x30, 0x05, 0x19, 0x20][i]).map((b) => b.toString(16).padStart(2, '0')).join(''),
    );
  });

  it('decrypts what it encrypts, for every byte value at every position', () => {
    const all = Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256));

    expect(decrypt(encrypt(all))).toEqual(all);
    expect(encrypt(all)).not.toEqual(all);
  });
});

describe('trackTitle', () => {
  it.each([
    ['5000', 1, 'K5000CP01'],
    ['5000', 12, 'K5000CP12'],
  ])('figure %s track %i is %s', (figure, track, title) => {
    expect(trackTitle(figure, track)).toBe(title);
  });
});

describe('stripTags', () => {
  it('removes ID3v2 tags at the start and an ID3v1 tag at the end', () => {
    const mp3 = Buffer.concat([id3v2('TIT2 my song'), id3v2('APIC cover'), AUDIO, id3v1()]);

    expect(stripTags(mp3)).toEqual(AUDIO);
  });

  it('leaves an untagged MP3 as it is', () => {
    expect(stripTags(AUDIO)).toEqual(AUDIO);
  });
});

describe('toFabaTrack', () => {
  it('replaces the tags with the title the box expects and encrypts the file', () => {
    const track = decrypt(toFabaTrack(Buffer.concat([id3v2('TIT2 my song'), AUDIO, id3v1()]), '5000', 3));

    expect(readTitle(track)).toBe('K5000CP03');
    expect(track.subarray(track.length - AUDIO.length)).toEqual(AUDIO);
  });

  it('writes the title frame byte for byte like the official tracks', () => {
    // The TIT2 frame of a real track from the device (figure 0010, track 1), decrypted.
    const official = '5449543200000017000001fffe4b00300030003100300043005000300031000000';

    const track = decrypt(toFabaTrack(AUDIO, '0010', 1));

    expect(track.subarray(0, 6).toString('hex')).toBe('494433030000'); // "ID3", version 2.3, no flags
    expect(track.subarray(10, 10 + official.length / 2).toString('hex')).toBe(official);
  });

  it('skips padding between the tags and the first audio frame', () => {
    const track = decrypt(toFabaTrack(Buffer.concat([id3v2('TIT2 my song'), Buffer.alloc(300), AUDIO]), '5000', 1));

    expect(track.subarray(track.length - AUDIO.length)).toEqual(AUDIO);
    expect(track.length).toBe(decrypt(toFabaTrack(AUDIO, '5000', 1)).length);
  });

  it.each([
    ['a text file', Buffer.from('hello, this is not audio')],
    ['64 KB of zeros before any frame', Buffer.concat([Buffer.alloc(64 * 1024), AUDIO])],
    ['an empty file', Buffer.alloc(0)],
    ['a tag with no audio', id3v2('TIT2 only a tag')],
  ])('refuses %s', (_, data) => {
    expect(() => toFabaTrack(data, '5000', 1)).toThrow('Not an MP3 file');
  });
});
