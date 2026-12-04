// The FABA track format: an MP3 whose only tag is an ID3v2.3 title "K<figure>CP<track>",
// scrambled byte by byte. Each byte is rotated left by 3 bits and XORed with a key byte
// that repeats every 4 bytes. The box checks the title: a track with any other title
// does not play.

const KEY = [0x30, 0x05, 0x19, 0x20];
const rotateLeft3 = (byte) => ((byte << 3) | (byte >> 5)) & 0xff;

// The cipher only depends on the byte and its position mod 4: one lookup table per position.
const ENCRYPT = KEY.map((key) => Uint8Array.from({ length: 256 }, (_, byte) => rotateLeft3(byte) ^ key));
const DECRYPT = ENCRYPT.map((table) => {
  const inverse = new Uint8Array(256);
  table.forEach((scrambled, byte) => {
    inverse[scrambled] = byte;
  });
  return inverse;
});

const transform = (input, tables) => {
  const output = Buffer.allocUnsafe(input.length);
  for (let i = 0; i < input.length; i++) output[i] = tables[i & 3][input[i]];
  return output;
};

export const encrypt = (data) => transform(data, ENCRYPT);
export const decrypt = (data) => transform(data, DECRYPT);

// The title the box expects for a track: K5000CP01 for track 1 of figure 5000.
export const trackTitle = (figureId, trackNumber) => `K${figureId}CP${String(trackNumber).padStart(2, '0')}`;

const synchsafe = (bytes) => (bytes[0] << 21) | (bytes[1] << 14) | (bytes[2] << 7) | bytes[3];

// The MP3 without its ID3 tags: every ID3v2 block at the start and an ID3v1 block at the end.
export function stripTags(mp3) {
  let start = 0;
  while (mp3.subarray(start, start + 3).toString('latin1') === 'ID3' && mp3.length >= start + 10) {
    const hasFooter = (mp3[start + 5] & 0x10) !== 0;
    start += 10 + synchsafe(mp3.subarray(start + 6, start + 10)) + (hasFooter ? 10 : 0);
  }
  let end = mp3.length;
  if (end - start >= 128 && mp3.subarray(end - 128, end - 125).toString('latin1') === 'TAG') end -= 128;
  return mp3.subarray(start, end);
}

// An ID3v2.3 tag holding only a title, laid out as in the official tracks:
// a TIT2 frame with UTF-16 text (byte order mark, little-endian) and a closing null.
function titleTag(title) {
  const text = Buffer.concat([Buffer.from([0x01, 0xff, 0xfe]), Buffer.from(`${title}\0`, 'utf16le')]);
  const frameHeader = Buffer.alloc(10);
  frameHeader.write('TIT2', 0, 'latin1');
  frameHeader.writeUInt32BE(text.length, 4);
  const size = frameHeader.length + text.length;
  const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
  return Buffer.concat([header, frameHeader, text]);
}

// Where the audio starts: the first MPEG frame header (11 set bits). Some encoders
// leave padding or junk between the tags and the first frame; a file with no frame
// in its first 64 KB is not an MP3.
const JUNK_LIMIT = 64 * 1024;
function firstFrame(data) {
  for (let i = 0; i + 1 < Math.min(data.length, JUNK_LIMIT); i++) {
    if (data[i] === 0xff && (data[i + 1] & 0xe0) === 0xe0) return i;
  }
  return -1;
}

// An MP3 file as a FABA track: tags replaced by the expected title, then scrambled.
export function toFabaTrack(mp3, figureId, trackNumber) {
  const withoutTags = stripTags(mp3);
  const start = firstFrame(withoutTags);
  if (start < 0) throw new Error('Not an MP3 file');
  const audio = withoutTags.subarray(start);
  return encrypt(Buffer.concat([titleTag(trackTitle(figureId, trackNumber)), audio]));
}

// The title of a decrypted track, or null when it has none.
export function readTitle(mp3) {
  if (mp3.subarray(0, 3).toString('latin1') !== 'ID3' || mp3.subarray(10, 14).toString('latin1') !== 'TIT2') return null;
  const size = mp3.readUInt32BE(14);
  const text = mp3.subarray(20, 20 + size);
  const body = text[0] === 1 ? text.subarray(3).toString('utf16le') : text.subarray(1).toString('latin1');
  return body.replace(/\0+$/, '');
}
