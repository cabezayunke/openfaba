// The FABA box shows up as a USB drive named FABA-BOX, with its tracks under MKI01/.
// Where the drive is mounted and how to eject it depend on the OS. Only macOS is
// implemented: to support another OS, add an entry for its process.platform value
// ('linux', 'win32') with the drive's mount path and an eject command.
import { execFile } from 'child_process';
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { join } from 'path';

const PLATFORMS = {
  darwin: {
    volume: '/Volumes/FABA-BOX',
    eject: (volume) => run('diskutil', ['unmount', volume]),
  },
};

// Runs a command without a shell and resolves with its output.
function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

const currentPlatform = () => PLATFORMS[process.platform];

// The folder holding the tracks, or null on an OS with no known location.
// FABA_MOUNT overrides it: used by the tests, and usable on an OS not supported yet.
export function deviceMountPoint() {
  if (process.env.FABA_MOUNT) return process.env.FABA_MOUNT;
  const platform = currentPlatform();
  return platform ? join(platform.volume, 'MKI01') : null;
}

export function isDeviceConnected() {
  const mountPoint = deviceMountPoint();
  return mountPoint !== null && existsSync(mountPoint);
}

export function ejectDevice() {
  const platform = currentPlatform();
  if (!platform) {
    return Promise.reject(new Error(`Eject is not supported on ${process.platform} yet`));
  }
  return platform.eject(platform.volume);
}

// Device folders are always K + 4 digits (e.g. K0128). Anything else, such as
// "../..", would let a request write or delete files outside the device.
export const isCharacterDir = (dir) => typeof dir === 'string' && /^K\d{4}$/.test(dir);

// Tracks are CP01.MKI, CP02.MKI…, numbered from the track's position in the list.
export const trackFileName = (index) => `CP${String(index + 1).padStart(2, '0')}.MKI`;

// Only real tracks: macOS also writes hidden "._CP01.MKI" files (extended attributes) on the
// box's FAT drive, and those must not count as tracks.
const isTrackFile = (name) => /^CP\d{2}\.MKI$/.test(name);

function characterDirPath(characterDir) {
  if (!isCharacterDir(characterDir)) throw new Error(`Invalid device folder: ${characterDir}`);
  return join(deviceMountPoint(), characterDir);
}

// Every character folder on the device that holds at least one track.
// The box has about 900 folders and a slow USB link, so a full scan takes seconds:
// it runs without blocking the server, requests that arrive meanwhile share it, and
// its result (or its error) is reused until this app changes a folder, the box is
// unplugged, or the user presses Refresh. Re-reading on a timer kept a slow box busy for good.
let lastScan = null; // { mountPoint, result: Promise, finished }

export function listCharacterFolders() {
  const mountPoint = deviceMountPoint();
  if (lastScan?.mountPoint !== mountPoint) {
    const scan = { mountPoint, result: scanCharacterFolders(mountPoint), finished: false };
    const finish = () => {
      scan.finished = true;
    };
    scan.result.then(finish, (e) => {
      finish();
      console.error('Error reading Faba:', e); // once: the error is reused until Refresh
    });
    lastScan = scan;
  }
  return lastScan.result;
}

// Called after this app changes a folder and when the box is unplugged, so the next
// listing reads the box again: a scan running now may have missed the change.
export function forgetFolderScan() {
  lastScan = null;
}

// Refresh: read the box again, unless a read is already running (it is fresh enough).
export function refreshFolderScan() {
  if (lastScan?.finished) lastScan = null;
}

async function scanCharacterFolders(mountPoint) {
  const folders = [];
  for (const entry of await readdir(mountPoint, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isCharacterDir(entry.name)) continue;
    const trackCount = (await readdir(join(mountPoint, entry.name))).filter(isTrackFile).length;
    if (trackCount > 0) folders.push({ folder: entry.name, trackCount });
  }
  return folders;
}

// Creates the character's folder if needed and removes its old tracks.
// Returns the path to write new tracks into and how many tracks were removed.
export function prepareCharacterFolder(characterDir) {
  const dir = characterDirPath(characterDir);
  mkdirSync(dir, { recursive: true });
  forgetFolderScan();
  const oldTracks = readdirSync(dir).filter(isTrackFile);
  for (const file of oldTracks) unlinkSync(join(dir, file));
  return { dir, removed: oldTracks.length };
}

// Deletes every file in the character's folder. Returns how many were deleted,
// or null when the folder does not exist.
export function clearCharacterFolder(characterDir) {
  const dir = characterDirPath(characterDir);
  if (!existsSync(dir)) return null;
  forgetFolderScan();
  const files = readdirSync(dir);
  for (const file of files) unlinkSync(join(dir, file));
  return files.length;
}

export const characterFolderExists = (characterDir) => existsSync(characterDirPath(characterDir));

// The track functions below read and write whole files on a slow USB drive, so they
// are async: the server keeps answering other requests meanwhile.

// The number of tracks in the character's folder (0 when it does not exist).
export async function countTracks(characterDir) {
  try {
    return (await readdir(characterDirPath(characterDir))).filter(isTrackFile).length;
  } catch (e) {
    if (e.code === 'ENOENT') return 0;
    throw e;
  }
}

// Track numbers start at 1 and fit the two digits of the file name.
export const isTrackNumber = (n) => Number.isInteger(n) && n >= 1 && n <= 99;

const trackPath = (characterDir, trackNumber) => {
  if (!isTrackNumber(trackNumber)) throw new Error(`Invalid track number: ${trackNumber}`);
  return join(characterDirPath(characterDir), trackFileName(trackNumber - 1));
};

export async function writeTrack(characterDir, trackNumber, data) {
  const path = trackPath(characterDir, trackNumber);
  await mkdir(characterDirPath(characterDir), { recursive: true });
  await writeFile(path, data);
  forgetFolderScan();
}

// Writes several tracks at once, e.g. to put a figure's tracks in a new order. Every
// new file is written beside the old ones first (CP01.MKI.new, which the box ignores)
// and only then renamed over them, so unplugging the box while writing loses nothing.
export async function replaceTracks(characterDir, tracks) {
  const paths = tracks.map(({ number }) => trackPath(characterDir, number));
  const written = [];
  try {
    for (const [i, { data }] of tracks.entries()) {
      await writeFile(`${paths[i]}.new`, data);
      written.push(`${paths[i]}.new`);
    }
  } catch (e) {
    for (const file of written) await rm(file, { force: true });
    throw e;
  }
  for (const path of paths) await rename(`${path}.new`, path);
  forgetFolderScan();
}

// The track's bytes, or null when it does not exist.
export async function readTrack(characterDir, trackNumber) {
  try {
    return await readFile(trackPath(characterDir, trackNumber));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// Deletes the character's folder and everything in it.
export async function removeCharacterFolder(characterDir) {
  await rm(characterDirPath(characterDir), { recursive: true, force: true });
  forgetFolderScan();
}
