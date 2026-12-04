// The FABA box shows up as a USB drive named FABA-BOX, with its tracks under MKI01/.
// Where the drive is mounted and how to eject it depend on the OS. Only macOS is
// implemented: to support another OS, add an entry for its process.platform value
// ('linux', 'win32') with the drive's mount path and an eject command.
import { execFile } from 'child_process';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'fs';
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

const isTrackFile = (name) => name.endsWith('.MKI');

function characterDirPath(characterDir) {
  if (!isCharacterDir(characterDir)) throw new Error(`Invalid device folder: ${characterDir}`);
  return join(deviceMountPoint(), characterDir);
}

// Every character folder on the device that holds at least one track.
export function listCharacterFolders() {
  const mountPoint = deviceMountPoint();
  return readdirSync(mountPoint)
    .filter((folder) => folder.startsWith('K'))
    .map((folder) => {
      const folderPath = join(mountPoint, folder);
      if (!statSync(folderPath).isDirectory()) return { folder, trackCount: 0 };
      return { folder, trackCount: readdirSync(folderPath).filter(isTrackFile).length };
    })
    .filter((f) => f.trackCount > 0);
}

// Creates the character's folder if needed and removes its old tracks.
// Returns the path to write new tracks into and how many tracks were removed.
export function prepareCharacterFolder(characterDir) {
  const dir = characterDirPath(characterDir);
  mkdirSync(dir, { recursive: true });
  const oldTracks = readdirSync(dir).filter(isTrackFile);
  for (const file of oldTracks) unlinkSync(join(dir, file));
  return { dir, removed: oldTracks.length };
}

// Deletes every file in the character's folder. Returns how many were deleted,
// or null when the folder does not exist.
export function clearCharacterFolder(characterDir) {
  const dir = characterDirPath(characterDir);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir);
  for (const file of files) unlinkSync(join(dir, file));
  return files.length;
}
