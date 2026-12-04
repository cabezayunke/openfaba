// Downloads from the myFaba S3 bucket: the only place track files are fetched from.
import { createWriteStream, unlinkSync } from 'fs';
import https from 'https';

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

// Download file with progress
export function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    try {
      checkDownloadUrl(url);
    } catch (err) {
      return reject(err);
    }

    https.get(url, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error(`Download failed: HTTP ${response.statusCode}`));
      }

      // Created only after a 200, so a failed download leaves no empty track on the device.
      const file = createWriteStream(destPath);
      let downloadedSize = 0;

      response.on('data', (chunk) => {
        downloadedSize += chunk.length;
      });

      response.pipe(file);

      file.on('finish', () => {
        file.close();
        resolve({ size: downloadedSize });
      });

      file.on('error', (err) => {
        unlinkSync(destPath);
        reject(err);
      });
    }).on('error', (err) => {
      reject(err);
    });
  });
}
