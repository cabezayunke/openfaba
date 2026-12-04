import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { crc32, fileNameOf, unzip, zip } from '../helpers/zip.js';

const FILES = [
  { name: 'openfaba-custom.json', data: Buffer.from('{"figures":{}}\n') },
  { name: 'K5000/01.mp3', data: Buffer.from([0xff, 0xfb, 1, 2, 3]) },
  { name: 'Plátano - 01.mp3', data: Buffer.alloc(0) },
];

it('computes the standard CRC-32', () => {
  expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
});

it('reads back what it writes, with UTF-8 names', () => {
  expect(unzip(zip(FILES))).toEqual(FILES);
});

it('writes zips that other tools open', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'openfaba-zip-')), 'a.zip');
  writeFileSync(file, zip(FILES));
  const script = 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("|".join(z.namelist()))';

  expect(execFileSync('python3', ['-c', script, file], { encoding: 'utf8' }).trim()).toBe(FILES.map((f) => f.name).join('|'));
});

it('reads compressed zips made by other tools, without their folder entries', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'openfaba-zip-')), 'a.zip');
  const script = [
    'import sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED)',
    'z.writestr("K5000/", "")',
    'z.writestr("K5000/01.mp3", b"abc" * 1000)',
    'z.close()',
  ].join('\n');
  execFileSync('python3', ['-c', script, file]);

  expect(unzip(readFileSync(file))).toEqual([{ name: 'K5000/01.mp3', data: Buffer.from('abc'.repeat(1000)) }]);
});

it('refuses to unpack more than a file says it holds', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'openfaba-zip-')), 'a.zip');
  const script = 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED); z.writestr("big.mp3", b"0" * 100000); z.close()';
  execFileSync('python3', ['-c', script, file]);
  const bomb = readFileSync(file);
  const directoryAt = bomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bomb.writeUInt32LE(10, directoryAt + 24); // claims 10 bytes

  expect(() => unzip(bomb)).toThrow(/Cannot create a Buffer larger than|maxOutputLength|larger than/);
});

it('refuses a file that is not a zip, and a damaged one', () => {
  expect(() => unzip(Buffer.from('hello'))).toThrow('Not a zip file');
  const damaged = zip([FILES[1]]);
  damaged[30 + 'K5000/01.mp3'.length] ^= 0xff; // first byte of the data
  expect(() => unzip(damaged)).toThrow('K5000/01.mp3: damaged');
});

it.each([
  ['Bedtime songs', 'Bedtime songs'],
  ['AC/DC: Live?', 'AC-DC- Live-'],
  ['  ', 'Untitled'],
  ['a\nb', 'a-b'],
])('makes %p a safe file name', (name, expected) => {
  expect(fileNameOf(name)).toBe(expected);
});
