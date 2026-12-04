// Downloads from the myFaba S3 bucket: the only place track files are fetched from.
import { createWriteStream, rmSync } from 'fs';
import https from 'https';
import { pipeline } from 'stream/promises';

// Track files come from the myFaba S3 bucket, e.g. myfaba.s3.eu-west-3.amazonaws.com.
// Refusing other hosts stops a request from making the server fetch arbitrary URLs.
const ALLOWED_DOWNLOAD_HOST = /^myfaba\.s3[.-]([a-z0-9-]+\.)?amazonaws\.com$/;

export function checkDownloadUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid audio URL');
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOST.test(parsed.hostname)) {
    throw new Error(`Audio URL host not allowed: ${parsed.hostname}`);
  }
}

// Give up on a download that sends nothing for this long, instead of hanging the sync.
const IDLE_TIMEOUT_MS = 30 * 1000;

// Saves the file at `url` to `destPath`. On any failure, including a connection
// that drops mid-file, it rejects and leaves no partial track on the device.
export function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    try {
      checkDownloadUrl(url);
    } catch (err) {
      return reject(err);
    }

    const request = https.get(url, { timeout: IDLE_TIMEOUT_MS }, async (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error(`Download failed: HTTP ${response.statusCode}`));
      }

      // Created only after a 200, so a failed download leaves no empty track on the device.
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
      });
      try {
        await pipeline(response, createWriteStream(destPath));
        resolve({ size });
      } catch (err) {
        rmSync(destPath, { force: true });
        reject(err);
      }
    });
    request.on('timeout', () => request.destroy(new Error('Download timed out')));
    request.on('error', reject);
  });
}
