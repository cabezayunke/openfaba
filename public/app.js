let fabaConnected = false;
let fabaContents = null; // null until the box has been read
let fabaReadError = null; // why the box could not be read, until Refresh
let characterMap = {}; // folder -> { title, image }
let audioMap = {}; // folder -> [{ audioUrl, title, ... }]
let customFigures = []; // [{ id, name, folder, nfcText, trackCount }]
let customListedWithBox = false; // the names are on the box: list again when it is plugged in or out
let customTracks = {}; // folder -> [{ audioUrl, title }], played back by the server
let deviceTracks = {}; // 'device-' + folder -> [{ audioUrl, title }], read from the box
let knownFigures = {}; // folder -> { name, language }, from myfaba-hacks' list of figure IDs
let currentPlayer = null; // { audio, folder, trackIndex }

// Check Faba status on load
async function checkFabaStatus(refresh = false) {
  try {
    const res = await fetch(refresh ? '/api/faba/status?refresh=1' : '/api/faba/status');
    const data = await res.json();

    const before = JSON.stringify(fabaContents);
    fabaConnected = data.connected;
    fabaContents = data.connected ? (data.contents ?? null) : null;
    fabaReadError = data.error || null;
    // The content grid marks what is on the box: draw it again once the box is read.
    if (JSON.stringify(fabaContents) !== before && Object.keys(characterMap).length > 0) await loadContent();

    const dot = document.getElementById('faba-status-dot');
    const text = document.getElementById('faba-status-text');

    if (fabaConnected) {
      dot.className = 'status-dot connected';
      text.textContent = 'FABA connected';
      document.getElementById('faba-disconnected').classList.add('hidden');
      document.getElementById('faba-connected').classList.remove('hidden');

      renderFabaFolders();
      if (!customListedWithBox) loadCustomFigures(); // just plugged in
    } else {
      dot.className = 'status-dot disconnected';
      text.textContent = 'FABA not connected';
      document.getElementById('faba-disconnected').classList.remove('hidden');
      document.getElementById('faba-connected').classList.add('hidden');
      if (customListedWithBox) loadCustomFigures(); // just unplugged
    }
  } catch (e) {
    console.error('Error checking Faba:', e);
  }
}

// Check auth status
async function checkAuthStatus() {
  try {
    const res = await fetch('/api/auth/status');
    const data = await res.json();

    const dot = document.getElementById('auth-status-dot');
    const text = document.getElementById('auth-status-text');

    if (data.authenticated) {
      dot.className = 'status-dot connected';
      text.textContent = 'Logged in';
      document.getElementById('login-card').classList.add('hidden');
      document.getElementById('content-card').classList.remove('hidden');
      document.getElementById('logout-btn').classList.remove('hidden');
      loadContent();
    } else {
      dot.className = 'status-dot disconnected';
      text.textContent = 'Not logged in';
      document.getElementById('login-card').classList.remove('hidden');
      document.getElementById('content-card').classList.add('hidden');
      document.getElementById('logout-btn').classList.add('hidden');
    }
  } catch (e) {
    console.error('Error checking auth:', e);
  }
}

// Login
async function login(event) {
  event.preventDefault();

  const email = document.getElementById('email').value;
  const password = document.getElementById('password').value;
  const errorDiv = document.getElementById('login-error');

  errorDiv.classList.add('hidden');
  showProgress('prepare', 'Logging in...', 'Checking credentials', '');

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const data = await res.json();

    if (data.success) {
      await checkAuthStatus();
    } else {
      errorDiv.textContent = data.error || 'Login failed';
      errorDiv.classList.remove('hidden');
    }
  } catch {
    errorDiv.textContent = 'Connection error';
    errorDiv.classList.remove('hidden');
  }

  hideProgress();
}

// Logout
async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  await checkAuthStatus();
}

// Values from the myFaba API and from device folder names are inserted into HTML,
// so escape them: a title like <img onerror=...> must render as text, not run.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// A string argument for an inline onclick: JSON-quote it for JS, then escape it for the attribute.
function jsArg(value) {
  return escapeHtml(JSON.stringify(String(value ?? '')));
}

// A small button showing a Lucide icon (public/icons.svg), named by a tooltip on hover
// and focus, and by its aria-label for screen readers. `onclick` is already escaped JS.
function iconButton(icon, label, onclick, style = 'btn-secondary') {
  return `<button type="button" class="btn-icon ${style}" onclick="${onclick}" aria-label="${escapeHtml(label)}" data-tip="${escapeHtml(label)}"><svg class="icon" aria-hidden="true"><use href="icons.svg#${icon}"></use></svg></button>`;
}

// Normalize characterDir: K128 -> K0128
function normalizeCharDir(dir) {
  if (!dir) return dir;
  const match = dir.match(/^K(\d+)$/);
  if (match) {
    return 'K' + match[1].padStart(4, '0');
  }
  return dir;
}

// Load content
async function loadContent() {
  const grid = document.getElementById('content-grid');
  const errorDiv = document.getElementById('content-error');

  try {
    // Fetch both characters and audio data in parallel
    const [charRes, audioRes] = await Promise.all([
      fetch('/api/content/characters'),
      fetch('/api/content/audio/0')  // 0 gets all audio
    ]);

    // The session ended (Cognito refused the token refresh): back to the login form.
    if (charRes.status === 401 || audioRes.status === 401) return checkAuthStatus();

    const charData = await charRes.json();
    const audioData = await audioRes.json();

    if (!charData.data || charData.data.length === 0) {
      grid.innerHTML = '<p>No content found in your account.</p>';
      return;
    }

    // Build track count and audio map from audio data
    const trackCounts = {};
    audioMap = {};
    if (audioData.data) {
      for (const group of audioData.data) {
        const dir = normalizeCharDir(group.characterDir);
        trackCounts[dir] = group.chapters?.length || 0;
        audioMap[dir] = group.chapters || [];
      }
    }

    // Build character map for faba folder display
    characterMap = {};
    for (const char of charData.data) {
      const dir = normalizeCharDir(char.characterDir);
      characterMap[dir] = {
        title: char.title || char.character || 'Untitled',
        image: char.daCharacterImage || char.characterImage || ''
      };
    }
    renderFabaFolders();

    // Sort: owned (have audio tracks) first
    const sortedChars = [...charData.data].sort((a, b) => {
      const aOwned = trackCounts[normalizeCharDir(a.characterDir)] ? 1 : 0;
      const bOwned = trackCounts[normalizeCharDir(b.characterDir)] ? 1 : 0;
      return bOwned - aOwned;
    });

    grid.innerHTML = sortedChars.map(char => {
      const normalizedDir = normalizeCharDir(char.characterDir);
      const fabaEntry = fabaContents?.find(f => f.folder === normalizedDir);
      const isSynced = !!fabaEntry;
      const title = char.title || char.character || 'Untitled';
      const trackCount = trackCounts[normalizedDir] || 0;
      const deviceTracks = fabaEntry ? fabaEntry.trackCount : 0;
      const isPartial = isSynced && trackCount > 0 && deviceTracks < trackCount;

      let badgeHtml = '';
      if (isPartial) {
        badgeHtml = `<div class="synced-badge partial">${deviceTracks}/${trackCount} tracks on the device</div>`;
      } else if (isSynced) {
        badgeHtml = '<div class="synced-badge">On the device</div>';
      }

      let syncLabel = 'Sync to the FABA';
      if (isPartial) syncLabel = 'Sync again: tracks are missing';
      else if (isSynced) syncLabel = 'Update on the FABA';

      const dirHtml = escapeHtml(normalizedDir);
      const dirArg = jsArg(normalizedDir);
      return `
        <div class="content-item">
          <img src="${escapeHtml(char.daCharacterImage || char.characterImage || 'https://via.placeholder.com/80')}" alt="${escapeHtml(title)}">
          <h3>${escapeHtml(title)}</h3>
          <div class="meta">
            ${dirHtml}${trackCount ? ` &middot; ${trackCount} tracks` : ''}
          </div>
          ${badgeHtml}
          ${trackCount > 0 ? `<div class="mini-player" id="player-${dirHtml}">
            <button class="btn-play" onclick="togglePlay(${dirArg})">&#9654;</button>
            <span class="player-track-name" id="player-track-${dirHtml}">Track 1/${trackCount}</span>
            <button class="btn-player-nav" onclick="prevTrack(${dirArg})">&lsaquo;</button>
            <button class="btn-player-nav" onclick="nextTrack(${dirArg})">&rsaquo;</button>
          </div>` : ''}
          <div class="actions">
            ${iconButton(isSynced && !isPartial ? 'refresh-cw' : 'hard-drive-download', syncLabel, `syncCharacter(${jsArg(char.id)}, ${dirArg}, ${jsArg(title)})`, isPartial ? 'btn-warning' : 'btn-sync')}
            ${trackCount > 0 ? iconButton('download', 'Download as MP3', `downloadZip(${jsArg(`/api/content/${normalizedDir}/download`)}, ${jsArg(title)})`) : ''}
            ${isSynced ? iconButton('trash-2', 'Delete from the FABA', `deleteCharacter(${dirArg})`, 'btn-danger') : ''}
          </div>
        </div>
      `;
    }).join('');
  } catch (e) {
    errorDiv.textContent = 'Error loading content: ' + e.message;
    errorDiv.classList.remove('hidden');
  }
}

// Sync character with SSE progress
async function syncCharacter(characterId, characterDir, characterName) {
  if (!fabaConnected) {
    alert('Connect the FABA before syncing!');
    return;
  }

  showProgress('prepare', `Syncing "${characterName}"`, 'Fetching details from the server...', '');

  try {
    // Get all audio data
    const audioRes = await fetch(`/api/content/audio/${characterId}`);
    const audioData = await audioRes.json();

    if (audioRes.status === 401) {
      hideProgress();
      return checkAuthStatus();
    }

    if (!audioData.data || audioData.data.length === 0) {
      hideProgress();
      alert('No audio tracks found.');
      return;
    }

    // Find the correct content group by characterDir
    const contentGroup = audioData.data.find(g => g.characterDir === characterDir);

    if (!contentGroup?.chapters || contentGroup.chapters.length === 0) {
      hideProgress();
      alert(`No tracks found for ${characterDir}. Available: ${audioData.data.map(g => g.characterDir).join(', ')}`);
      return;
    }

    const tracks = contentGroup.chapters;

    // Use fetch with streaming POST for sync progress
    const response = await fetch('/api/sync/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ characterDir, tracks })
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = JSON.parse(line.slice(6));

        if (data.step === 'done') {
          // The last event carries the results as JSON for the page, not to be shown.
          finished = true;
          let results = [];
          try {
            results = JSON.parse(data.detail).results ?? [];
          } catch {}
          const failed = results.filter(r => !r.success);
          await checkFabaStatus(); // redraws the content too
          if (failed.length === 0) {
            finishProgress('complete', document.getElementById('progress-title').textContent, document.getElementById('progress-detail').textContent);
            closeProgressSoon(1500);
          } else {
            const lines = failed.map(r => `${r.filename}: ${r.error}`).join('\n');
            finishProgress('error', `${failed.length} of ${results.length} tracks failed`, `${lines}\nPress Sync again to retry them.`);
          }
        } else if (data.step === 'error' && !data.progress) {
          // An error that stops the whole sync. A failed track carries its track number in
          // `progress`; the sync goes on and lists it at the end.
          finished = true;
          finishProgress('error', data.message, data.detail);
        } else {
          updateProgress(data.step, data.message, data.detail, data.progress, data.total);
        }
      }
    }
    if (!finished) finishProgress('error', 'Sync stopped', 'The app stopped answering before the sync finished. Press Sync again to retry.');

  } catch (e) {
    finishProgress('error', 'Sync failed', e.message);
  }
}

// Delete character from device
async function deleteCharacter(folder) {
  if (!confirm(`Delete the content in folder ${folder}?`)) {
    return;
  }

  showProgress('prepare', 'Deleting...', `Removing content from ${folder}`, '');

  try {
    const res = await fetch(`/api/sync/character/${folder}`, { method: 'DELETE' });
    const data = await res.json();

    if (data.success) {
      await checkFabaStatus(); // redraws the content too
      alert('Content deleted!');
    } else {
      alert('Error: ' + data.error);
    }
  } catch (e) {
    alert('Error: ' + e.message);
  }

  hideProgress();
}

// Eject Faba
async function ejectFaba() {
  if (!confirm('Safely eject the FABA?')) {
    return;
  }

  showProgress('prepare', 'Ejecting...', 'Unmounting the device', '');

  try {
    const res = await fetch('/api/faba/eject', { method: 'POST' });
    const data = await res.json();

    if (data.success) {
      await checkFabaStatus();
      alert('FABA ejected! You can unplug it.');
    } else {
      alert('Error: ' + data.error);
    }
  } catch (e) {
    alert('Error: ' + e.message);
  }

  hideProgress();
}

// Progress helpers
let progressCloseTimer = null; // closes a finished overlay; cancelled when a new task starts

function closeProgressSoon(ms) {
  clearTimeout(progressCloseTimer);
  progressCloseTimer = setTimeout(hideProgress, ms);
}

function showProgress(step, title, stepText, detail) {
  clearTimeout(progressCloseTimer); // a sync that just finished must not close this one
  document.getElementById('progress-close').classList.add('hidden');
  document.getElementById('progress-title').textContent = title;
  document.getElementById('progress-step').textContent = stepText;
  document.getElementById('progress-detail').textContent = detail;
  document.getElementById('progress-bar').style.width = '0%';
  document.getElementById('progress-spinner').classList.remove('hidden');
  updateProgressStatus(step);
  document.getElementById('progress-overlay').classList.remove('hidden');
}

function updateProgress(step, message, detail, progress, total) {
  document.getElementById('progress-title').textContent = message;
  document.getElementById('progress-step').textContent = total > 0 ? `${progress} of ${total}` : '';
  document.getElementById('progress-detail').textContent = detail;

  if (total > 0) {
    const percent = Math.round((progress / total) * 100);
    document.getElementById('progress-bar').style.width = percent + '%';
  }

  updateProgressStatus(step);

  if (step === 'complete') {
    document.getElementById('progress-spinner').classList.add('hidden');
  }
}

function updateProgressStatus(step) {
  const statusEl = document.getElementById('progress-status');
  statusEl.className = 'progress-status ' + step;

  const labels = {
    prepare: 'Preparing',
    download: 'Download',
    write: 'Writing',
    complete: 'Complete',
    error: 'Error',
    done: 'Done'
  };
  statusEl.textContent = labels[step] || step;
}

// The end of a long task: the overlay stays open with its outcome and a Close button.
function finishProgress(step, title, detail) {
  document.getElementById('progress-title').textContent = title;
  document.getElementById('progress-step').textContent = '';
  document.getElementById('progress-detail').textContent = detail;
  document.getElementById('progress-spinner').classList.add('hidden');
  updateProgressStatus(step);
  const close = document.getElementById('progress-close');
  close.classList.remove('hidden');
  document.getElementById('progress-overlay').classList.remove('hidden');
  close.focus();
}

// While the tracks modal is open, a file dropped outside its drop zone must not make
// the browser leave the page to open it.
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (event) => {
    if (!document.getElementById('tracks-modal').classList.contains('hidden')) event.preventDefault();
  });
}

// Escape closes the overlay once it can be closed, and the tracks modal.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!document.getElementById('progress-close').classList.contains('hidden')) hideProgress();
  else if (!document.getElementById('tracks-modal').classList.contains('hidden')) closeTracksModal();
});

function hideProgress() {
  document.getElementById('progress-close').classList.add('hidden');
  document.getElementById('progress-overlay').classList.add('hidden');
  document.getElementById('progress-spinner').classList.remove('hidden');
}

// Audio player
// Purchased tracks stream from myFaba; custom ones are decrypted by the server.
// The device list plays what is on the box, under a 'device-' key so its player
// elements don't clash with the content grid's for the same folder.
const tracksOf = (folder) => audioMap[folder] || customTracks[folder] || deviceTracks[folder];

function togglePlay(folder) {
  const tracks = tracksOf(folder);
  if (!tracks || tracks.length === 0) return;

  // If already playing this folder, pause/resume
  if (currentPlayer && currentPlayer.folder === folder) {
    if (currentPlayer.audio.paused) {
      currentPlayer.audio.play();
      updatePlayButton(folder, true);
    } else {
      currentPlayer.audio.pause();
      updatePlayButton(folder, false);
    }
    return;
  }

  // Stop any current playback
  stopPlayer();

  // Start new playback
  playTrack(folder, 0);
}

function playTrack(folder, index) {
  const tracks = tracksOf(folder);
  if (!tracks || index < 0 || index >= tracks.length) return;

  stopPlayer();

  const track = tracks[index];
  const url = track.audioUrlMP3 || track.audioUrl;
  if (!url) return;

  const audio = new Audio(url);
  currentPlayer = { audio, folder, trackIndex: index };

  audio.addEventListener('ended', () => {
    if (index + 1 < tracks.length) {
      playTrack(folder, index + 1);
    } else {
      stopPlayer();
    }
  });

  audio.play();
  updatePlayButton(folder, true);
  updateTrackLabel(folder, index);
}

function prevTrack(folder) {
  if (currentPlayer && currentPlayer.folder === folder) {
    playTrack(folder, Math.max(0, currentPlayer.trackIndex - 1));
  } else {
    playTrack(folder, 0);
  }
}

function nextTrack(folder) {
  const tracks = tracksOf(folder);
  if (!tracks) return;
  if (currentPlayer && currentPlayer.folder === folder) {
    const next = currentPlayer.trackIndex + 1;
    if (next < tracks.length) {
      playTrack(folder, next);
    }
  } else {
    playTrack(folder, 0);
  }
}

function stopPlayer() {
  if (currentPlayer) {
    currentPlayer.audio.pause();
    currentPlayer.audio.src = '';
    updatePlayButton(currentPlayer.folder, false);
    currentPlayer = null;
  }
}

function updatePlayButton(folder, playing) {
  const btn = document.querySelector(`#player-${folder} .btn-play`);
  if (!btn) return;
  btn.innerHTML = playing ? '&#9646;&#9646;' : '&#9654;';
  btn.classList.toggle('playing', playing);
}

function updateTrackLabel(folder, index) {
  const label = document.getElementById(`player-track-${folder}`);
  if (!label) return;
  const tracks = tracksOf(folder);
  const track = tracks[index];
  const name = track.title || `Track ${index + 1}`;
  label.textContent = `${name} (${index + 1}/${tracks.length})`;
}

// Render faba folders with character names
function renderFabaFolders() {
  const foldersDiv = document.getElementById('faba-folders');
  if (!foldersDiv) return;

  if (fabaReadError) {
    foldersDiv.innerHTML = `<p style="color: var(--text-muted); font-size: 0.85rem;">Couldn't read the device (${escapeHtml(fabaReadError)}). Press Refresh to try again.</p>`;
    return;
  }
  if (fabaContents === null) {
    foldersDiv.innerHTML = '<p style="color: var(--text-muted); font-size: 0.85rem;">Reading the device…</p>';
    return;
  }
  if (fabaContents.length === 0) {
    foldersDiv.innerHTML = '<p style="color: var(--text-muted); font-size: 0.85rem;">No content on the device</p>';
    return;
  }

  // Your content (bought or custom) first, then figures with a known name, then the rest.
  const custom = customNames();
  const rank = (folder) => (characterMap[folder] || custom[folder] ? 0 : knownFigures[folder] ? 1 : 2);
  const sortedContents = [...fabaContents].sort((a, b) => rank(a.folder) - rank(b.folder));

  // The search matches the name, the folder and the language; the language filter
  // keeps the figures sold in that language (some are sold in several).
  // Accents are ignored: "platano" finds "Plátano".
  const plain = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const query = plain(document.getElementById('faba-search').value.trim());
  const wantedLanguage = document.getElementById('faba-language').value;
  const describe = (f) => {
    const char = characterMap[f.folder] || custom[f.folder];
    const known = knownFigures[f.folder];
    return { ...f, char, known, name: char?.title || known?.name || f.folder };
  };
  const shown = sortedContents.map(describe).filter(({ folder, known, name }) => {
    const languages = known?.language.split(', ') ?? [];
    if (wantedLanguage && !languages.includes(wantedLanguage)) return false;
    return !query || [name, folder, known?.language ?? ''].some((text) => plain(text).includes(query));
  });

  // Every folder keeps its tracks, so one that is playing goes on when filtered out.
  deviceTracks = Object.fromEntries(fabaContents.map((f) => [
    `device-${f.folder}`,
    Array.from({ length: f.trackCount }, (_, i) => ({
      audioUrl: `/api/faba/tracks/${encodeURIComponent(f.folder)}/${i + 1}`,
      title: `Track ${i + 1}`
    }))
  ]));
  if (shown.length === 0) {
    foldersDiv.innerHTML = '<p style="color: var(--text-muted); font-size: 0.85rem;">Nothing on the device matches</p>';
    return;
  }
  foldersDiv.innerHTML = shown.map(({ char, known, name, ...f }) => {
    const language = known ? `<span class="faba-folder-language">${escapeHtml(known.language)}</span>` : '';
    const img = char?.image ? `<img src="${escapeHtml(char.image)}" class="faba-folder-img">` : '';
    const key = `device-${f.folder}`;
    const keyHtml = escapeHtml(key);
    const keyArg = jsArg(key);
    return `
      <div class="faba-folder">
        ${img}
        <span class="faba-folder-name">${escapeHtml(name)}${language}</span>
        <span class="track-count">${escapeHtml(f.trackCount)} tracks</span>
        <div class="mini-player faba-folder-player" id="player-${keyHtml}">
          <button class="btn-play" onclick="togglePlay(${keyArg})" title="Play from the device">&#9654;</button>
          <span class="player-track-name" id="player-track-${keyHtml}"></span>
          <button class="btn-player-nav" onclick="prevTrack(${keyArg})">&lsaquo;</button>
          <button class="btn-player-nav" onclick="nextTrack(${keyArg})">&rsaquo;</button>
        </div>
        <button class="faba-folder-delete" onclick="deleteCharacter(${jsArg(f.folder)})" title="Delete from the device">&times;</button>
      </div>
    `;
  }).join('');

  // The list is redrawn on every status check: show the track that is playing again.
  if (deviceTracks[currentPlayer?.folder]) {
    updatePlayButton(currentPlayer.folder, !currentPlayer.audio.paused);
    updateTrackLabel(currentPlayer.folder, currentPlayer.trackIndex);
  }
}

// QR Scanner
let html5QrCode = null;

function openQrScanner() {
  document.getElementById('qr-modal').classList.remove('hidden');
  document.getElementById('qr-result').classList.add('hidden');
  document.getElementById('manual-code').value = '';
  switchQrTab('camera');
}

function closeQrScanner() {
  stopQrScanner();
  document.getElementById('qr-modal').classList.add('hidden');
}

function switchQrTab(tab) {
  document.getElementById('tab-camera').classList.toggle('active', tab === 'camera');
  document.getElementById('tab-manual').classList.toggle('active', tab === 'manual');
  document.getElementById('qr-camera-section').classList.toggle('hidden', tab !== 'camera');
  document.getElementById('qr-manual-section').classList.toggle('hidden', tab !== 'manual');
  document.getElementById('qr-submit-btn').classList.toggle('hidden', tab === 'camera');

  if (tab === 'camera') {
    startQrScanner();
  } else {
    stopQrScanner();
    document.getElementById('manual-code').focus();
  }
}

function startQrScanner() {
  if (html5QrCode) return;

  const scanner = new Html5Qrcode("qr-reader");
  html5QrCode = scanner;
  scanner.start(
    { facingMode: "environment" },
    { fps: 10, qrbox: { width: 250, height: 250 } },
    onQrCodeSuccess,
    () => {} // ignore errors
  ).then(() => {
    // Closed or switched to manual entry while the camera was starting: turn it off.
    if (html5QrCode !== scanner) stopCamera(scanner);
  }).catch(err => {
    console.error("Camera error:", err);
    if (html5QrCode !== scanner) return; // already closed
    html5QrCode = null;
    showQrResult(false, "Can't access the camera. Use manual entry instead.");
    switchQrTab('manual');
  });
}

// html5-qrcode's stop() throws, rather than rejecting, when the camera is not running
// (permission refused, or still starting). Never let that escape: it would leave the
// scanner set and make every later Cancel throw before the window closes.
function stopCamera(scanner) {
  try {
    scanner.stop().catch(() => {});
  } catch {
    // not running: nothing to stop
  }
}

function stopQrScanner() {
  const scanner = html5QrCode;
  html5QrCode = null;
  if (scanner) stopCamera(scanner);
}

async function onQrCodeSuccess(decodedText) {
  stopQrScanner();
  await registerCode(decodedText);
}

async function submitManualCode() {
  const code = document.getElementById('manual-code').value.trim().toUpperCase();
  if (!code) {
    showQrResult(false, "Enter a code");
    return;
  }
  await registerCode(code);
}

async function registerCode(code) {
  showQrResult(null, "Registering...");

  try {
    const res = await fetch('/api/content/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });

    const data = await res.json();

    if (data.success) {
      showQrResult(true, "Content registered!");
      await loadContent();
      setTimeout(closeQrScanner, 2000);
    } else {
      showQrResult(false, data.error || "Invalid code");
      // Restart scanner for camera mode
      if (!document.getElementById('qr-camera-section').classList.contains('hidden')) {
        setTimeout(startQrScanner, 1500);
      }
    }
  } catch (e) {
    showQrResult(false, "Error: " + e.message);
  }
}

function showQrResult(success, message) {
  const el = document.getElementById('qr-result');
  el.classList.remove('hidden', 'success', 'error');
  if (success === true) el.classList.add('success');
  else if (success === false) el.classList.add('error');
  el.textContent = message;
}

// Reads the box again: the list is only re-read on request, after this app changes
// it, or when the box is plugged in, because a full read of a slow box takes minutes.
async function refreshFabaContents() {
  const button = document.getElementById('faba-refresh');
  button.disabled = true;
  button.textContent = 'Reading…';
  try {
    await checkFabaStatus(true);
  } finally {
    button.disabled = false;
    button.textContent = 'Refresh';
  }
}

async function loadKnownFigures() {
  try {
    knownFigures = await (await fetch('/known-figures.json')).json();
    const languages = new Set(Object.values(knownFigures).flatMap((figure) => figure.language.split(', ')));
    document.getElementById('faba-language').innerHTML +=
      [...languages].sort().map((language) => `<option>${escapeHtml(language)}</option>`).join('');
    renderFabaFolders();
  } catch (e) {
    console.error('Error loading the known figures:', e); // the list just shows folder numbers
  }
}

// Initialize
loadKnownFigures();
renderFabaFolders();
checkFabaStatus();
checkAuthStatus();
loadCustomFigures();

// Check the Faba status again 5 seconds after each check finishes, so a slow
// answer never makes checks pile up on the server.
async function pollFabaStatus() {
  await checkFabaStatus();
  setTimeout(pollFabaStatus, 5000);
}
setTimeout(pollFabaStatus, 5000);

// Custom figures
const customNames = () => Object.fromEntries(customFigures.map(f => [f.folder, { title: f.name }]));
const byFileName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
let tracksModalFigure = null; // the figure the tracks modal adds to, or null for a new one
let orderingFigure = null; // the ID of the figure whose track order is being edited
const trackOrders = {}; // order list key -> [{ label, value, loading? }], in the order shown

async function loadCustomFigures() {
  const grid = document.getElementById('custom-grid');
  try {
    const res = await fetch('/api/custom');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    customFigures = data.figures || [];
    customListedWithBox = !!data.connected;
  } catch (e) {
    grid.textContent = 'Error loading custom figures: ' + e.message;
    return;
  }

  customTracks = {};
  for (const f of customFigures) {
    customTracks[f.folder] = Array.from({ length: f.trackCount || 0 }, (_, i) => ({
      audioUrl: `/api/custom/${f.id}/tracks/${i + 1}`,
      title: `${f.name} ${i + 1}`
    }));
  }
  renderFabaFolders();
  renderCustomFigures();
}

function renderCustomFigures() {
  const grid = document.getElementById('custom-grid');
  if (!customListedWithBox) {
    grid.innerHTML = '<p class="custom-help">Connect the FABA to see your custom figures: their names are saved on it.</p>';
    return;
  }
  if (customFigures.length === 0) {
    grid.innerHTML = '<p class="custom-help">No custom figures yet.</p>';
    return;
  }

  grid.innerHTML = customFigures.map(f => {
    const folderHtml = escapeHtml(f.folder);
    const folderArg = jsArg(f.folder);
    const idArg = jsArg(f.id);
    return `
      <div class="content-item">
        <h3>${escapeHtml(f.name)}</h3>
        <div class="meta">${folderHtml} &middot; ${escapeHtml(f.trackCount)} tracks</div>
        <div class="nfc-text">
          NFC tag: <code>${escapeHtml(f.nfcText)}</code>
          <button type="button" class="btn-secondary btn-small" onclick="copyNfcText(${jsArg(f.nfcText)})">Copy</button>
        </div>
        ${f.trackCount > 0 ? `<div class="mini-player" id="player-${folderHtml}">
          <button class="btn-play" onclick="togglePlay(${folderArg})">&#9654;</button>
          <span class="player-track-name" id="player-track-${folderHtml}">Track 1/${f.trackCount}</span>
          <button class="btn-player-nav" onclick="prevTrack(${folderArg})">&lsaquo;</button>
          <button class="btn-player-nav" onclick="nextTrack(${folderArg})">&rsaquo;</button>
        </div>` : ''}
        <div class="actions">
          ${iconButton('list-plus', 'Add tracks', `openTracksModal(${idArg})`, 'btn-sync')}
          ${f.trackCount > 1 ? iconButton('arrow-up-down', 'Order tracks', `editTrackOrder(${idArg})`) : ''}
          ${iconButton('pencil', 'Rename', `renameCustomFigure(${idArg})`)}
          ${f.trackCount > 0 ? iconButton('download', 'Download as MP3', `downloadZip(${jsArg(`/api/custom/${f.id}/download`)}, ${jsArg(f.name)})`) : ''}
          ${iconButton('trash-2', 'Delete', `deleteCustomFigure(${idArg})`, 'btn-danger')}
        </div>
        ${orderingFigure === f.id ? `<div class="track-order-editor">
          <ol class="track-order" id="order-${escapeHtml(f.id)}"></ol>
          <div class="actions">
            <button class="btn-sync" onclick="saveTrackOrder(${idArg})">Save order</button>
            <button class="btn-secondary" onclick="cancelTrackOrder()">Cancel</button>
          </div>
        </div>` : ''}
      </div>
    `;
  }).join('');
  if (orderingFigure && trackOrders[orderingFigure]) renderTrackOrder(orderingFigure);
}

// A list of tracks with buttons to move each one up or down.
function renderTrackOrder(key, focus) {
  const list = document.getElementById(`order-${key}`);
  if (!list) return;
  const items = trackOrders[key];
  const keyArg = jsArg(key);
  // Only the tracks modal can remove tracks: the others list what is already on the box.
  const removable = key === 'modal';
  list.innerHTML = items.map((item, i) => `
    <li${item.loading ? ' class="loading"' : ''}>
      <span class="track-order-name">${escapeHtml(item.label)}</span>
      <button type="button" class="btn-player-nav" onclick="moveTrack(${keyArg}, ${i}, -1)" aria-label="Move ${escapeHtml(item.label)} up" ${i === 0 ? 'disabled' : ''}>&uarr;</button>
      <button type="button" class="btn-player-nav" onclick="moveTrack(${keyArg}, ${i}, 1)" aria-label="Move ${escapeHtml(item.label)} down" ${i === items.length - 1 ? 'disabled' : ''}>&darr;</button>
      ${removable ? `<button type="button" class="btn-player-nav" onclick="removeTrack(${i})" aria-label="Remove ${escapeHtml(item.label)}"><svg class="icon" aria-hidden="true"><use href="icons.svg#x"></use></svg></button>` : ''}
    </li>
  `).join('');
  if (removable) updateTracksModal();
  // Keep the keyboard on the track that moved, so it can be moved again.
  if (focus) list.children[focus.index]?.querySelectorAll('button')[focus.delta < 0 ? 0 : 1]?.focus();
}

function moveTrack(key, index, delta) {
  const items = trackOrders[key];
  const to = index + delta;
  if (to < 0 || to >= items.length) return;
  [items[index], items[to]] = [items[to], items[index]];
  const atEdge = to === 0 || to === items.length - 1;
  renderTrackOrder(key, { index: to, delta: atEdge ? -delta : delta });
}

const trackLabel = (name) => name.replace(/\.mp3$/i, '');
const isMp3 = (file) => file.type === 'audio/mpeg' || /\.mp3$/i.test(file.name);

// The tracks modal: MP3 files (picked or dropped) and YouTube links, put in order,
// then saved as a new figure or added after an existing figure's tracks.
function openTracksModal(id) {
  if (!fabaConnected) return alert('Connect the FABA first!');
  tracksModalFigure = id ? customFigures.find(f => f.id === id) : null;
  trackOrders.modal = [];
  document.getElementById('tracks-title').textContent = tracksModalFigure ? `Add tracks to "${tracksModalFigure.name}"` : 'New figure';
  const name = document.getElementById('tracks-name');
  name.value = '';
  name.hidden = !!tracksModalFigure;
  name.required = !tracksModalFigure;
  document.getElementById('tracks-youtube').value = '';
  renderTrackOrder('modal');
  document.getElementById('tracks-modal').classList.remove('hidden');
  (tracksModalFigure ? document.querySelector('#drop-zone button') : name).focus();
}

function closeTracksModal() {
  document.getElementById('tracks-modal').classList.add('hidden');
  trackOrders.modal = [];
}

function updateTracksModal() {
  const items = trackOrders.modal;
  const loading = items.some(item => item.loading);
  const save = document.getElementById('tracks-save');
  document.getElementById('tracks-empty').hidden = items.length > 0;
  save.disabled = items.length === 0 || loading;
  save.textContent = loading ? 'Downloading…' : tracksModalFigure ? `Add ${items.length} track${items.length === 1 ? '' : 's'}` : 'Create figure';
}

function removeTrack(index) {
  trackOrders.modal.splice(index, 1);
  renderTrackOrder('modal');
}

// New files go after the ones already listed, in natural file name order.
function addTrackFiles(files) {
  const mp3s = [...files].filter(isMp3).sort(byFileName);
  const skipped = files.length - mp3s.length;
  trackOrders.modal.push(...mp3s.map(file => ({ label: trackLabel(file.name), value: file })));
  renderTrackOrder('modal');
  if (skipped > 0) alert(`${skipped} file${skipped === 1 ? ' is' : 's are'} not MP3 and ${skipped === 1 ? 'was' : 'were'} left out.`);
}

function pickTracks(event) {
  addTrackFiles([...event.target.files]);
  event.target.value = '';
}

function dragOverTracks(event) {
  event.preventDefault();
  document.getElementById('drop-zone').classList.add('dragging');
}

function dragLeaveTracks() {
  document.getElementById('drop-zone').classList.remove('dragging');
}

function dropTracks(event) {
  event.preventDefault();
  dragLeaveTracks();
  addTrackFiles([...(event.dataTransfer?.files ?? [])]);
}

// Downloads the video's audio on the server; the track shows as downloading meanwhile.
async function addYouTubeTrack() {
  const input = document.getElementById('tracks-youtube');
  const url = input.value.trim();
  if (!url) return;
  input.value = '';
  const item = { label: `Downloading ${url}…`, loading: true };
  const list = trackOrders.modal; // a new list once the modal is closed or opened again
  list.push(item);
  renderTrackOrder('modal');
  try {
    const res = await fetch('/api/youtube', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    const title = decodeURIComponent(res.headers.get('X-Track-Title') || 'YouTube');
    item.label = title;
    item.value = new File([await res.blob()], `${title}.mp3`, { type: 'audio/mpeg' });
    item.loading = false;
  } catch (e) {
    list.splice(list.indexOf(item), 1);
    if (list === trackOrders.modal) alert(`Couldn't add ${url}: ${e.message}`);
  }
  // Nothing to update if the modal was closed meanwhile: that download is just dropped.
  if (list === trackOrders.modal) renderTrackOrder('modal');
}

// A new figure is created before the modal closes: if that fails (a name the box
// refuses, the box unplugged), the modal stays open with its tracks, nothing lost.
async function saveTracksModal(event) {
  event.preventDefault();
  const save = document.getElementById('tracks-save');
  if (save.disabled) return; // nothing to add, a download running, or already saving
  const files = trackOrders.modal.map(item => item.value);
  let figure = tracksModalFigure;
  const firstNumber = figure ? (figure.trackCount || 0) + 1 : 1;
  if (!figure) {
    const name = document.getElementById('tracks-name').value.trim();
    if (!name) return alert('Give the figure a name.');
    save.disabled = true;
    try {
      figure = await customRequest('POST', '/api/custom', { name });
    } catch (e) {
      alert('Error: ' + e.message);
      updateTracksModal();
      return;
    }
  }
  closeTracksModal();
  return changeCustomFigures(() => uploadCustomTracks(figure, files, firstNumber));
}

function editTrackOrder(id) {
  const figure = customFigures.find(f => f.id === id);
  orderingFigure = id;
  trackOrders[id] = Array.from({ length: figure.trackCount }, (_, i) => ({
    label: figure.tracks?.[i] || `Track ${i + 1}`,
    value: i + 1
  }));
  renderCustomFigures();
}

function cancelTrackOrder() {
  orderingFigure = null;
  renderCustomFigures();
}

function saveTrackOrder(id) {
  const figure = customFigures.find(f => f.id === id);
  const order = trackOrders[id].map(item => item.value);
  return changeCustomFigures(async () => {
    showProgress('write', `Reordering "${figure.name}"`, '', 'Rewriting the moved tracks on the FABA');
    await customRequest('PUT', `/api/custom/${id}/order`, { order });
    orderingFigure = null;
  });
}

// Downloads a zip the server builds. Fetched first, so an error shows a message
// instead of downloading the error.
async function downloadZip(url, title) {
  showProgress('download', `Preparing "${title}"`, '', 'Collecting the tracks…');
  try {
    const res = await fetch(url);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const utf8Name = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const name = utf8Name ? decodeURIComponent(utf8Name) : (disposition.match(/filename="([^"]+)"/)?.[1] ?? 'download.zip');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await res.blob());
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    hideProgress();
  } catch (e) {
    hideProgress();
    alert('Download failed: ' + e.message);
  }
}

function backUpCustomFigures() {
  if (!fabaConnected) return alert('Connect the FABA first!');
  return downloadZip('/api/custom/backup', 'Custom figures backup');
}

function pickBackupToRestore() {
  if (!fabaConnected) return alert('Connect the FABA first!');
  document.getElementById('custom-restore-file').click();
}

async function restoreCustomFigures(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  showProgress('write', 'Restoring custom figures', '', file.name);
  try {
    const res = await fetch('/api/custom/restore', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    hideProgress();
    const lines = data.restored.map(f => `Restored ${f.name} (K${f.id}, ${f.trackCount} tracks)`);
    lines.push(...data.skipped.map(f => `Skipped ${f.name || f.id}: ${f.reason}`));
    alert(lines.join('\n') || 'The backup has no figures.');
  } catch (e) {
    hideProgress();
    alert('Restore failed: ' + e.message);
  }
  await loadCustomFigures();
  checkFabaStatus();
}

async function copyNfcText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    prompt('Copy the NFC tag text:', text);
  }
}

// Sends a JSON request and returns the parsed answer, or throws the server's error.
async function customRequest(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Uploads the files as tracks firstNumber, firstNumber + 1..., in the order given,
// each titled with its file name so it can be told apart when ordering.
async function uploadCustomTracks(figure, sorted, firstNumber) {
  if (firstNumber + sorted.length - 1 > 99) {
    throw new Error(`A figure holds at most 99 tracks; "${figure.name}" has ${firstNumber - 1}.`);
  }
  showProgress('write', `Writing "${figure.name}" to FABA`, '', '');
  for (let i = 0; i < sorted.length; i++) {
    const number = firstNumber + i;
    updateProgress('write', `Writing "${figure.name}" to FABA`, `Track ${number}: ${sorted[i].name}`, i, sorted.length);
    const res = await fetch(`/api/custom/${figure.id}/tracks/${number}?title=${encodeURIComponent(trackLabel(sorted[i].name))}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'audio/mpeg' },
      body: sorted[i]
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(`${sorted[i].name}: ${data.error || `HTTP ${res.status}`}`);
    }
  }
  updateProgress('complete', 'Done!', `${sorted.length} tracks written to "${figure.name}"`, sorted.length, sorted.length);
}

// Runs a change to the box, then shows the new state.
async function changeCustomFigures(change) {
  if (!fabaConnected) {
    alert('Connect the FABA first!');
    return;
  }
  try {
    await change();
    setTimeout(hideProgress, 800);
  } catch (e) {
    hideProgress();
    alert('Error: ' + e.message);
  }
  await loadCustomFigures();
  checkFabaStatus();
}

async function renameCustomFigure(id) {
  const figure = customFigures.find(f => f.id === id);
  const name = prompt('New name:', figure.name);
  if (!name || name === figure.name) return;
  try {
    await customRequest('PATCH', `/api/custom/${id}`, { name });
  } catch (e) {
    alert('Error: ' + e.message);
  }
  await loadCustomFigures();
}

function deleteCustomFigure(id) {
  const figure = customFigures.find(f => f.id === id);
  if (!confirm(`Delete "${figure.name}" and its tracks from the FABA?`)) return;
  return changeCustomFigures(() => customRequest('DELETE', `/api/custom/${id}`));
}
