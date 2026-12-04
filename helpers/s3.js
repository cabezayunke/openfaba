// Track downloads, only from the places myFaba serves its track files from.
import { createWriteStream, rmSync } from 'fs';
import https from 'https';
import { pipeline } from 'stream/promises';

// Track files come from the myFaba S3 bucket (e.g. myfaba.s3.eu-west-3.amazonaws.com) or,
// since late 2026, from myFaba's download function on AWS Lambda. Refusing other hosts
// stops a request from making the server fetch arbitrary URLs. The Lambda host is pinned
// exactly: anyone can create a Lambda URL. If myFaba moves it, sync fails with
// "Audio URL host not allowed: <host>" and the new host goes here.
const ALLOWED_S3_HOST = /^myfaba\.s3[.-]([a-z0-9-]+\.)?amazonaws\.com$/;
const ALLOWED_LAMBDA_HOST = '35pxktpdzecy4ctqdoroxknmsm0nvenh.lambda-url.eu-west-3.on.aws';
const isAllowedHost = (host) => ALLOWED_S3_HOST.test(host) || host === ALLOWED_LAMBDA_HOST;

export function checkDownloadUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid audio URL');
  }
  if (parsed.protocol !== 'https:' || !isAllowedHost(parsed.hostname)) {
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

// The file at `url` in memory, for the MP3 downloads. Redirects are refused: they
// could lead off the allowed hosts.
export async function fetchTrack(url) {
  checkDownloadUrl(url);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5 * 60 * 1000) });
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
