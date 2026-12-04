// The FABA box shows up as a USB drive named FABA-BOX, with its tracks under MKI01/.
// Where the drive is mounted and how to eject it depend on the OS. Only macOS is
// implemented: to support another OS, add an entry for its process.platform value
// ('linux', 'win32') with the drive's mount path and an eject command.
import { execFile } from 'child_process';
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'fs/promises';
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
// its result is reused for a minute or until this app changes a folder.
const SCAN_REUSE_MS = 60 * 1000;
let lastScan = null; // { mountPoint, startedAt, result: Promise }

export function listCharacterFolders() {
  const mountPoint = deviceMountPoint();
  const reusable = lastScan?.mountPoint === mountPoint && Date.now() - lastScan.startedAt < SCAN_REUSE_MS;
  if (!reusable) {
    const scan = { mountPoint, startedAt: Date.now(), result: scanCharacterFolders(mountPoint) };
    scan.result.catch(() => {
      if (lastScan === scan) lastScan = null; // retry on the next request
    });
    lastScan = scan;
  }
  return lastScan.result;
}

// Called after this app changes a folder, so the next listing shows the change.
export function forgetFolderScan() {
  lastScan = null;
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
