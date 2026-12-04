// The FABA box shows up as a USB drive named FABA-BOX, with its tracks under MKI01/.
// Where the drive is mounted and how to eject it depend on the OS. Only macOS is
// implemented: to support another OS, add an entry for its process.platform value
// ('linux', 'win32') with the drive's mount path and an eject command.
import { execFile } from 'child_process';
import { existsSync } from 'fs';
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
