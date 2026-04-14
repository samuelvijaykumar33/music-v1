// ═══════════════════════════════════════════════
// XOANON Music — script.js v4
// Full featured offline music player
// ═══════════════════════════════════════════════

// ── PWA Install
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById('install-btn')?.classList.remove('hidden');
});
window.addEventListener('appinstalled', () => {
  document.getElementById('install-btn')?.classList.add('hidden');
  deferredPrompt = null;
});
function triggerInstall() {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  deferredPrompt.userChoice.then(() => { deferredPrompt = null; });
}

// ── Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () =>
    navigator.serviceWorker.register('./sw.js').catch(e => console.warn('SW:', e))
  );
}

// ── IndexedDB
const DB_NAME = 'XoanonMusicDB_v4';
const DB_VER  = 1;
let db;

function initDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => { db = req.result; resolve(); };
    req.onupgradeneeded = e => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains('songs')) {
        const s = d.createObjectStore('songs', { keyPath: 'id' });
        s.createIndex('artist', 'artist', { unique: false });
        s.createIndex('album',  'album',  { unique: false });
      }
      if (!d.objectStoreNames.contains('playlists')) d.createObjectStore('playlists', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('trash'))     d.createObjectStore('trash',     { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta'))      d.createObjectStore('meta',      { keyPath: 'key' });
      if (!d.objectStoreNames.contains('playlog'))   d.createObjectStore('playlog',   { keyPath: 'id', autoIncrement: true });
    };
  });
}

function dbPut(store, obj)    { return new Promise((res,rej) => { const tx=db.transaction(store,'readwrite'); tx.objectStore(store).put(obj); tx.oncomplete=res; tx.onerror=()=>rej(tx.error); }); }
function dbGetAll(store)      { return new Promise(res => { const tx=db.transaction(store,'readonly'); const req=tx.objectStore(store).getAll(); req.onsuccess=()=>res(req.result||[]); req.onerror=()=>res([]); }); }
function dbDelete(store, id)  { return new Promise((res,rej) => { const tx=db.transaction(store,'readwrite'); tx.objectStore(store).delete(id); tx.oncomplete=res; tx.onerror=()=>rej(tx.error); }); }
function dbGet(store, key)    { return new Promise(res => { const tx=db.transaction(store,'readonly'); const req=tx.objectStore(store).get(key); req.onsuccess=()=>res(req.result); req.onerror=()=>res(null); }); }

// Playlog — every play is a timestamped record
function logPlay(songId, artistId, albumId, durationSecs) {
  if (!db) return;
  const tx  = db.transaction('playlog', 'readwrite');
  tx.objectStore('playlog').add({
    songId, artistId, albumId,
    ts: Date.now(),
    duration: durationSecs || 0
  });
}

function getPlaylog() {
  return new Promise(res => {
    const tx  = db.transaction('playlog', 'readonly');
    const req = tx.objectStore('playlog').getAll();
    req.onsuccess = () => res(req.result || []);
    req.onerror   = () => res([]);
  });
}

// ── State
const state = {
  songs: [], playlists: [], trash: [],
  currentIndex: -1, isPlaying: false,
  shuffle: false, repeat: false,
  currentPage: 'songs',
  queue: [], queueIndex: -1,
  recentlyPlayed: [], favourites: [],
  playCounts: {},
  settings: {
    theme: 'dark', language: 'en',
    albumGridView: false, hiddenTabs: [],
    sortBy: 'name', playbackSpeed: 1.0,
  }
};

const audio = document.getElementById('audio-player');

// ── Settings
function saveSettings() { localStorage.setItem('xoanon_settings', JSON.stringify(state.settings)); }
function loadSettings() {
  try { const s = JSON.parse(localStorage.getItem('xoanon_settings')); if (s) Object.assign(state.settings, s); } catch(e) {}
  applyTheme(state.settings.theme);
  audio.playbackRate = state.settings.playbackSpeed || 1.0;
}
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  state.settings.theme = theme;
  saveSettings();
  // Re-render settings if open
  if (state.currentPage === 'settings') renderSettings();
}

// ── Init
window.addEventListener('load', async () => {
  loadSettings();
  audio.volume = 1.0;
  try {
    await initDB();
    const [stored, plists, trashed, recent, favs, counts] = await Promise.all([
      dbGetAll('songs'), dbGetAll('playlists'), dbGetAll('trash'),
      dbGet('meta','recentlyPlayed'), dbGet('meta','favourites'), dbGet('meta','playCounts')
    ]);
    if (stored.length) {
      state.songs = stored.map(s => ({ ...s, url: URL.createObjectURL(s.file) }));
    }
    state.playlists      = plists;
    state.trash          = trashed;
    state.recentlyPlayed = recent?.value  || [];
    state.favourites     = favs?.value    || [];
    state.playCounts     = counts?.value  || {};
    renderAll();
    updateHiddenTabs();
    setupMediaSession();
    if (!stored.length) showToast('Tap the folder icon to load your music', 4000);
  } catch(e) { console.error('Init:', e); showToast('Storage error. Try reloading.'); }
});

// ── Media Session API (lock screen / notification controls)
function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.setActionHandler('play',          () => { audio.play(); });
  navigator.mediaSession.setActionHandler('pause',         () => { audio.pause(); });
  navigator.mediaSession.setActionHandler('nexttrack',     () => nextTrack());
  navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
  navigator.mediaSession.setActionHandler('seekto', e => {
    if (e.seekTime !== undefined) audio.currentTime = e.seekTime;
  });
}

function updateMediaSession(song) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title:  song.name,
    artist: song.artist,
    album:  song.album,
    artwork: song.artworkUrl
      ? [{ src: song.artworkUrl, sizes: '512x512', type: 'image/jpeg' }]
      : [{ src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 96 96'%3E%3Crect width='96' height='96' fill='%231e1e1e'/%3E%3Ccircle cx='48' cy='48' r='24' fill='none' stroke='%23bb86fc' stroke-width='4'/%3E%3Ccircle cx='48' cy='48' r='8' fill='%23bb86fc'/%3E%3C/svg%3E", sizes:'96x96', type:'image/svg+xml' }]
  });
  navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
}

// ── Library Access
async function loadMusicLibrary() {
  if ('showDirectoryPicker' in window) {
    try {
      const dir = await window.showDirectoryPicker({ mode: 'read' });
      showToast('Scanning library...');
      await scanDirectory(dir);
      return;
    } catch(e) { if (e.name === 'AbortError') return; }
  }
  document.getElementById('file-input').click();
}

async function scanDirectory(dirHandle) {
  const exts = ['mp3','wav','m4a','flac','ogg','aac','opus','wma'];
  let count = 0;
  async function walk(handle) {
    for await (const [name, entry] of handle.entries()) {
      if (entry.kind === 'file' && exts.includes(name.split('.').pop().toLowerCase())) {
        const file = await entry.getFile();
        await processSongFile(file);
        count++;
        if (count % 20 === 0) showToast(`Loaded ${count} songs...`);
      } else if (entry.kind === 'directory') {
        await walk(entry);
      }
    }
  }
  await walk(dirHandle);
  renderAll();
  showToast(`✓ ${count} songs loaded`);
}

async function handleFileInput(event) {
  const exts = ['mp3','wav','m4a','flac','ogg','aac','opus'];
  const files = Array.from(event.target.files).filter(f => exts.includes(f.name.split('.').pop().toLowerCase()));
  if (!files.length) return;
  showToast(`Loading ${files.length} songs...`);
  for (const file of files) await processSongFile(file);
  renderAll();
  showToast(`✓ ${files.length} songs loaded`);
  showPage('songs');
}

async function processSongFile(file) {
  const id = file.name + '_' + file.size;
  if (state.songs.find(s => s.id === id)) return;

  // Always start with clean filename as base — never show garbled text
  let name   = file.name.replace(/\.[^.]+$/, '').trim();
  let artist = 'Unknown Artist';
  let album  = 'Unknown Album';
  let artworkUrl = null, duration = 0;

  // Parse "Artist - Title" from filename
  if (name.includes(' - ')) {
    const p = name.split(' - ');
    artist = p[0].trim();
    name   = p.slice(1).join(' - ').trim();
  }

  // Try ID3 tags — only override if they're clean readable text
  try {
    const meta = await readID3(file);
    if (meta.title  && meta.title.length  > 0) name   = meta.title;
    if (meta.artist && meta.artist.length > 0) artist = meta.artist;
    if (meta.album  && meta.album.length  > 0) album  = meta.album;
    if (meta.artworkUrl) artworkUrl = meta.artworkUrl;
    if (meta.duration)   duration   = meta.duration;
  } catch(e) {}

  // Final sanity — if name still looks garbled after tags, revert to filename
  const rawName = file.name.replace(/\.[^.]+$/, '').trim();
  if (!isReadable(name)) name = rawName;
  if (!isReadable(artist)) artist = 'Unknown Artist';
  if (!isReadable(album))  album  = 'Unknown Album';

  const song = { id, name, artist, album, artworkUrl, duration, file };
  await dbPut('songs', song);
  state.songs.push({ ...song, url: URL.createObjectURL(file) });
}

// Rescan artwork AND fix garbled names for existing songs
async function rescanArtwork() {
  showToast('Rescanning library...', 6000);
  let artUpdated = 0, nameFixed = 0;
  for (let i = 0; i < state.songs.length; i++) {
    const song = state.songs[i];
    try {
      const meta = await readID3(song.file);
      let changed = false;
      const dbSong = await dbGet('songs', song.id);
      if (!dbSong) continue;

      // Fix artwork
      if (!song.artworkUrl && meta.artworkUrl) {
        song.artworkUrl = meta.artworkUrl;
        dbSong.artworkUrl = meta.artworkUrl;
        changed = true; artUpdated++;
      }
      // Fix garbled name
      if (meta.title && isReadable(meta.title) && !isReadable(song.name)) {
        song.name = meta.title;
        dbSong.name = meta.title;
        changed = true; nameFixed++;
      }
      if (meta.artist && isReadable(meta.artist) && !isReadable(song.artist)) {
        song.artist = meta.artist;
        dbSong.artist = meta.artist;
        changed = true;
      }
      // If still garbled, fall back to filename
      if (!isReadable(song.name)) {
        const fallback = song.file.name.replace(/\.[^.]+$/, '').trim();
        song.name = fallback;
        dbSong.name = fallback;
        changed = true; nameFixed++;
      }

      if (changed) await dbPut('songs', dbSong);
    } catch(e) {}
  }
  renderAll();
  const msg = [];
  if (artUpdated > 0) msg.push(`${artUpdated} artwork found`);
  if (nameFixed  > 0) msg.push(`${nameFixed} names fixed`);
  showToast(msg.length ? `✓ ${msg.join(', ')}` : 'Rescan complete');
}

// Detect garbled / corrupted text — returns false if looks like mojibake
function isReadable(str) {
  if (!str || str.length === 0) return false;
  let bad = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    // Allow: printable ASCII, common Latin, spaces, Tamil, Hindi, Telugu, Malayalam, Chinese/Japanese/Korean
    const isLatin    = code >= 0x20  && code <= 0x024F;
    const isCJK      = code >= 0x4E00 && code <= 0x9FFF;
    const isIndic    = code >= 0x0900 && code <= 0x0D7F;
    const isArabic   = code >= 0x0600 && code <= 0x06FF;
    const isCommon   = code >= 0x2000 && code <= 0x206F;
    if (!isLatin && !isCJK && !isIndic && !isArabic && !isCommon) bad++;
  }
  // If more than 35% chars are outside known ranges → garbled
  return (bad / str.length) < 0.35;
}

// ── ID3v2 reader — full rewrite with robust APIC extraction
function readID3(file) {
  return new Promise(resolve => {
    // Read up to 10MB to catch artwork embedded anywhere in the file
    const readSize = Math.min(file.size, 10 * 1024 * 1024);
    const reader   = new FileReader();

    reader.onload = e => {
      try {
        const buf = new Uint8Array(e.target.result);
        const tags = {};

        // ── Verify ID3v2 header
        if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return resolve(tags);

        const ver      = buf[3]; // ID3 version (3 = v2.3, 4 = v2.4)
        const flags    = buf[5];
        const hasExt   = (flags & 0x40) !== 0;

        // ID3v2 total tag size (synchsafe integers)
        const tagSize  = ((buf[6]&0x7f)<<21)|((buf[7]&0x7f)<<14)|((buf[8]&0x7f)<<7)|(buf[9]&0x7f);

        let pos = 10;
        // Skip extended header if present
        if (hasExt) {
          const extSize = (buf[10]<<24)|(buf[11]<<16)|(buf[12]<<8)|buf[13];
          pos += extSize;
        }

        const end = Math.min(pos + tagSize, buf.length);

        while (pos < end - 10) {
          // Frame ID — 4 chars in v2.3/v2.4, 3 chars in v2.2
          let fid, sz, dataStart;

          if (ver >= 3) {
            fid  = String.fromCharCode(buf[pos],buf[pos+1],buf[pos+2],buf[pos+3]);
            if (fid === '\0\0\0\0') break;

            // Frame size — synchsafe in v2.4, regular in v2.3
            if (ver === 4) {
              sz = ((buf[pos+4]&0x7f)<<21)|((buf[pos+5]&0x7f)<<14)|((buf[pos+6]&0x7f)<<7)|(buf[pos+7]&0x7f);
            } else {
              sz = (buf[pos+4]<<24)|(buf[pos+5]<<16)|(buf[pos+6]<<8)|buf[pos+7];
            }
            dataStart = pos + 10;
          } else {
            // ID3v2.2 — 3-byte frame IDs and 3-byte sizes
            fid  = String.fromCharCode(buf[pos],buf[pos+1],buf[pos+2]);
            if (fid === '\0\0\0') break;
            sz   = (buf[pos+3]<<16)|(buf[pos+4]<<8)|buf[pos+5];
            dataStart = pos + 6;
            // Map v2.2 frame IDs to v2.3 equivalents
            if (fid === 'TT2') fid = 'TIT2';
            if (fid === 'TP1') fid = 'TPE1';
            if (fid === 'TAL') fid = 'TALB';
            if (fid === 'PIC') fid = 'APIC';
          }

          if (sz <= 0 || sz > 8 * 1024 * 1024) break;
          if (dataStart + sz > buf.length) break;

          const frame = buf.slice(dataStart, dataStart + sz);

          // ── Text frames
          if (fid === 'TIT2' || fid === 'TPE1' || fid === 'TALB') {
            const enc  = frame[0];
            let text   = '';
            try {
              if (enc === 1 || enc === 2) {
                // UTF-16 — detect BOM properly
                const slice = frame.slice(1);
                const bom0  = slice[0], bom1 = slice[1];
                const isLE  = bom0 === 0xFF && bom1 === 0xFE;
                const isBE  = bom0 === 0xFE && bom1 === 0xFF;
                const codec = isBE ? 'utf-16be' : 'utf-16le';
                // Skip BOM bytes if present
                const data  = (isLE || isBE) ? slice.slice(2) : slice;
                text = new TextDecoder(codec, { fatal: false }).decode(data);
              } else if (enc === 3) {
                text = new TextDecoder('utf-8', { fatal: true }).decode(frame.slice(1));
              } else {
                // enc === 0: Latin-1/ISO-8859-1
                text = new TextDecoder('iso-8859-1', { fatal: false }).decode(frame.slice(1));
              }
            } catch(e) {
              // UTF-8 strict failed — try latin1 as last resort
              try { text = new TextDecoder('iso-8859-1', { fatal: false }).decode(frame.slice(1)); } catch(e2) {}
            }

            const clean = text.replace(/\0/g,'').trim();

            // Garbled text detection — if >40% chars are non-ASCII/non-printable, discard
            if (clean && isReadable(clean)) {
              if (fid === 'TIT2') tags.title  = clean;
              if (fid === 'TPE1') tags.artist = clean;
              if (fid === 'TALB') tags.album  = clean;
            }
          }

          // ── APIC — album art
          if (fid === 'APIC' && !tags.artworkUrl) {
            try {
              let i = 1; // skip encoding byte
              const enc = frame[0];

              // Skip MIME type (null terminated ASCII)
              const mimeStart = i;
              while (i < frame.length && frame[i] !== 0) i++;
              const mime = new TextDecoder('ascii').decode(frame.slice(mimeStart, i)) || 'image/jpeg';
              i++; // skip null terminator

              i++; // skip picture type byte (0x03 = front cover etc)

              // Skip description (null terminated, encoding-aware)
              if (enc === 1 || enc === 2) {
                // UTF-16 null = two bytes 0x00 0x00
                while (i < frame.length - 1 && !(frame[i] === 0 && frame[i+1] === 0)) i += 2;
                i += 2;
              } else {
                while (i < frame.length && frame[i] !== 0) i++;
                i++;
              }

              if (i < frame.length) {
                const imgData = frame.slice(i);
                if (imgData.length > 100) { // sanity check — real image
                  const actualMime = mime.includes('png') ? 'image/png' : 'image/jpeg';
                  const blob       = new Blob([imgData], { type: actualMime });
                  tags.artworkUrl  = URL.createObjectURL(blob);
                }
              }
            } catch(apicErr) {
              console.warn('APIC parse error:', apicErr);
            }
          }

          // Advance to next frame
          pos = dataStart + sz;
        }

        resolve(tags);
      } catch(e) {
        console.warn('ID3 parse error:', e);
        resolve({});
      }
    };

    reader.onerror = () => resolve({});
    reader.readAsArrayBuffer(file.slice(0, readSize));
  });
}

// ── Sort
function getSortedSongs() {
  const s = [...state.songs];
  if (state.settings.sortBy === 'name')   s.sort((a,b) => a.name.localeCompare(b.name));
  if (state.settings.sortBy === 'artist') s.sort((a,b) => a.artist.localeCompare(b.artist));
  if (state.settings.sortBy === 'album')  s.sort((a,b) => a.album.localeCompare(b.album));
  if (state.settings.sortBy === 'recent') {
    s.sort((a,b) => {
      const ai = state.recentlyPlayed.indexOf(a.id);
      const bi = state.recentlyPlayed.indexOf(b.id);
      return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    });
  }
  if (state.settings.sortBy === 'plays') {
    s.sort((a,b) => (state.playCounts[b.id]||0) - (state.playCounts[a.id]||0));
  }
  return s;
}

// ── Search
let searchQuery = '';
function onSearch(val) {
  searchQuery = val.toLowerCase().trim();
  renderSongs();
}
function clearSearch() {
  searchQuery = '';
  document.getElementById('search-input').value = '';
  renderSongs();
}

function getFilteredSongs() {
  const sorted = getSortedSongs();
  if (!searchQuery) return sorted;
  return sorted.filter(s =>
    s.name.toLowerCase().includes(searchQuery) ||
    s.artist.toLowerCase().includes(searchQuery) ||
    s.album.toLowerCase().includes(searchQuery)
  );
}

// ── Navigation
function showPage(pageId) {
  const titles = { songs:'Songs', albums:'Albums', artists:'Artists', playlists:'Playlists', settings:'Settings' };
  document.getElementById('header-title').textContent = titles[pageId] || pageId;

  // Show/hide search bar
  const searchBar = document.getElementById('search-bar');
  searchBar.style.display = pageId === 'songs' ? 'flex' : 'none';

  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById(`page-${pageId}`)?.classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === pageId));
  state.currentPage = pageId;

  if (pageId === 'songs')     renderSongs();
  if (pageId === 'albums')    renderAlbums();
  if (pageId === 'artists')   renderArtists();
  if (pageId === 'playlists') renderPlaylists();
  if (pageId === 'settings')  renderSettings();
}

// ── Queue management
function buildQueue(startIndex) {
  const songs = getFilteredSongs();
  state.queue = songs.map((s,i) => i);
  state.queueIndex = startIndex;
  if (state.shuffle) {
    // Fisher-Yates shuffle keeping startIndex at front
    for (let i = state.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i+1));
      [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
    }
    const pos = state.queue.indexOf(startIndex);
    [state.queue[0], state.queue[pos]] = [state.queue[pos], state.queue[0]];
    state.queueIndex = 0;
  }
}

// ── Playback
function loadTrack(index) {
  const songs = getFilteredSongs();
  if (index < 0 || index >= songs.length) return;
  state.currentIndex = index;
  const song = songs[index];
  audio.src = song.url;
  audio.playbackRate = state.settings.playbackSpeed || 1.0;
  audio.load();
  updatePlayerUI(song);
  updateMediaSession(song);
  highlightPlaying(index);
  trackPlayed(song.id);
}

function trackPlayed(id) {
  const song = state.songs.find(s => s.id === id);
  // Recently played
  state.recentlyPlayed = [id, ...state.recentlyPlayed.filter(x => x !== id)].slice(0, 50);
  dbPut('meta', { key:'recentlyPlayed', value: state.recentlyPlayed });
  // Play count
  state.playCounts[id] = (state.playCounts[id] || 0) + 1;
  dbPut('meta', { key:'playCounts', value: state.playCounts });
  // Playlog entry for Rewind
  if (song) logPlay(id, song.artist, song.album, song.duration || 0);
}

function togglePlay() {
  if (state.currentIndex === -1 && state.songs.length) { playTrack(0); return; }
  audio.paused ? audio.play().catch(()=>{}) : audio.pause();
}

function playTrack(index) {
  buildQueue(index);
  loadTrack(index);
  audio.play().catch(()=>{});
}

function nextTrack() {
  const songs = getFilteredSongs();
  if (!songs.length) return;
  let next;
  if (state.queue.length && state.queueIndex < state.queue.length - 1) {
    state.queueIndex++;
    next = state.queue[state.queueIndex];
  } else {
    next = state.shuffle
      ? Math.floor(Math.random() * songs.length)
      : (state.currentIndex + 1) % songs.length;
  }
  loadTrack(next);
  audio.play().catch(()=>{});
}

function prevTrack() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  const songs = getFilteredSongs();
  if (!songs.length) return;
  let prev;
  if (state.queue.length && state.queueIndex > 0) {
    state.queueIndex--;
    prev = state.queue[state.queueIndex];
  } else {
    prev = state.shuffle
      ? Math.floor(Math.random() * songs.length)
      : (state.currentIndex - 1 + songs.length) % songs.length;
  }
  loadTrack(prev);
  audio.play().catch(()=>{});
}

function toggleShuffle() {
  state.shuffle = !state.shuffle;
  document.getElementById('shuffle-btn').classList.toggle('active', state.shuffle);
  if (state.currentIndex >= 0) buildQueue(state.currentIndex);
}

function toggleRepeat() {
  const modes = [false, 'all', 'one'];
  state.repeat = modes[(modes.indexOf(state.repeat) + 1) % 3];
  document.getElementById('repeat-icon').textContent = state.repeat === 'one' ? 'repeat_one' : 'repeat';
  document.getElementById('repeat-btn').classList.toggle('active', state.repeat !== false);
}

function toggleFavourite() {
  const songs = getFilteredSongs();
  const song  = songs[state.currentIndex];
  if (!song) return;
  const idx = state.favourites.indexOf(song.id);
  if (idx >= 0) state.favourites.splice(idx,1);
  else state.favourites.unshift(song.id);
  dbPut('meta', { key:'favourites', value: state.favourites });
  updateFavBtn();
}
function updateFavBtn() {
  const songs = getFilteredSongs();
  const song  = songs[state.currentIndex];
  const isFav = song && state.favourites.includes(song.id);
  const btn   = document.getElementById('fav-btn');
  if (btn) {
    btn.classList.toggle('active', isFav);
    btn.querySelector('.material-symbols-rounded').style.fontVariationSettings = isFav ? "'FILL' 1" : "'FILL' 0";
  }
}

function changeSpeed(val) {
  state.settings.playbackSpeed = parseFloat(val);
  audio.playbackRate = state.settings.playbackSpeed;
  document.getElementById('speed-label').textContent = val + 'x';
  saveSettings();
}

function changeVolume(val) {
  audio.volume = parseFloat(val);
}

function seekAudio(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  const pct  = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  if (audio.duration) audio.currentTime = pct * audio.duration;
}

// ── Audio events
audio.addEventListener('play', () => {
  state.isPlaying = true;
  updatePlayButtons();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
});
audio.addEventListener('pause', () => {
  state.isPlaying = false;
  updatePlayButtons();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
});
audio.addEventListener('ended', () => {
  if (state.repeat === 'one') { audio.play(); return; }
  nextTrack();
});
audio.addEventListener('timeupdate', () => {
  if (!audio.duration) return;
  const pct = (audio.currentTime / audio.duration) * 100;
  document.getElementById('progress-fill').style.width = pct + '%';
  document.getElementById('time-current').textContent  = fmt(audio.currentTime);
  document.getElementById('mini-progress-fill').style.width = pct + '%';
  if ('mediaSession' in navigator && audio.duration) {
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate,
        position: audio.currentTime,
      });
    } catch(e) {}
  }
});
audio.addEventListener('loadedmetadata', () => {
  document.getElementById('time-total').textContent = fmt(audio.duration);
});

function updatePlayButtons() {
  const ic = state.isPlaying ? 'pause' : 'play_arrow';
  document.getElementById('player-play-icon').textContent = ic;
  document.getElementById('mini-play-icon').textContent   = ic;
}

function updatePlayerUI(song) {
  document.getElementById('mini-player').classList.add('visible');
  if (!song) return;
  document.getElementById('mini-title').textContent    = song.name;
  document.getElementById('mini-artist').textContent   = song.artist;
  document.getElementById('player-title').textContent  = song.name;
  document.getElementById('player-artist').textContent = song.artist;
  document.getElementById('player-album').textContent  = song.album;

  // Album art
  const covers = document.querySelectorAll('.cover-art-img');
  covers.forEach(img => {
    if (song.artworkUrl) {
      img.src   = song.artworkUrl;
      img.style.display = 'block';
      img.nextElementSibling?.style && (img.nextElementSibling.style.display = 'none');
    } else {
      img.style.display = 'none';
      img.nextElementSibling?.style && (img.nextElementSibling.style.display = '');
    }
  });

  updateFavBtn();
  updatePlayButtons();
}

function highlightPlaying(index) {
  document.querySelectorAll('.list-item').forEach((el,i) => el.classList.toggle('playing', i === index));
}

function toggleFullPlayer() {
  if (state.currentIndex === -1) return;
  document.getElementById('full-player').classList.toggle('open');
}

// ── Swipe gestures for full player
let touchStartY = 0, touchStartX = 0;
const fp = document.getElementById('full-player');
fp.addEventListener('touchstart', e => {
  touchStartY = e.touches[0].clientY;
  touchStartX = e.touches[0].clientX;
}, { passive: true });
fp.addEventListener('touchend', e => {
  const dy = e.changedTouches[0].clientY - touchStartY;
  const dx = e.changedTouches[0].clientX - touchStartX;
  if (Math.abs(dy) > Math.abs(dx)) {
    if (dy > 80) toggleFullPlayer(); // swipe down = close
  } else {
    if (dx < -60) nextTrack();       // swipe left = next
    if (dx > 60)  prevTrack();       // swipe right = prev
  }
}, { passive: true });

// ── Queue view
function showQueue() {
  const songs  = getFilteredSongs();
  const modal  = document.getElementById('modal');
  modal.innerHTML = `
    <div class="modal-box">
      <div class="modal-header">
        <h3>Up Next (${songs.length})</h3>
        <button onclick="closeModal()"><span class="material-symbols-rounded">close</span></button>
      </div>
      <div class="modal-body" id="queue-list">
        ${songs.map((s,i) => `
          <div class="list-item ${i === state.currentIndex ? 'playing' : ''}" onclick="playTrack(${i});closeModal()">
            <div class="item-icon">${s.artworkUrl
              ? `<img src="${s.artworkUrl}" style="width:100%;height:100%;object-fit:cover;border-radius:6px">`
              : `<span class="material-symbols-rounded">music_note</span>`}
            </div>
            <div class="item-info">
              <div class="item-title">${esc(s.name)}</div>
              <div class="item-subtitle">${esc(s.artist)}</div>
            </div>
            ${i === state.currentIndex ? '<span class="material-symbols-rounded" style="color:var(--primary);margin-right:8px">equalizer</span>' : ''}
          </div>`).join('')}
      </div>
    </div>`;
  modal.classList.add('open');
}

// ── Render Songs
function renderSongs() {
  const c     = document.getElementById('songs-list');
  const songs = getFilteredSongs();

  if (!songs.length && !searchQuery) {
    c.innerHTML = `
      <div class="empty-state">
        <span class="material-symbols-rounded">library_music</span>
        <p>Your music library is empty.</p>
        <button class="primary-btn" onclick="loadMusicLibrary()">
          <span class="material-symbols-rounded">folder_open</span> Load Music
        </button>
      </div>`;
    return;
  }
  if (!songs.length && searchQuery) {
    c.innerHTML = `<div class="empty-state"><span class="material-symbols-rounded">search_off</span><p>No results for "${esc(searchQuery)}"</p></div>`;
    return;
  }

  c.innerHTML = '';
  songs.forEach((song, i) => {
    const isFav = state.favourites.includes(song.id);
    const el = document.createElement('div');
    el.className = 'list-item' + (i === state.currentIndex ? ' playing' : '');
    el.innerHTML = `
      <div class="item-icon">
        ${song.artworkUrl
          ? `<img src="${song.artworkUrl}" style="width:100%;height:100%;object-fit:cover;border-radius:6px" loading="lazy">`
          : `<span class="material-symbols-rounded">music_note</span>`}
      </div>
      <div class="item-info" onclick="playTrack(${i})">
        <div class="item-title">${esc(song.name)}</div>
        <div class="item-subtitle">${esc(song.artist)} · ${song.duration ? fmt(song.duration) : esc(song.album)}</div>
      </div>
      <div class="item-action" onclick="showSongMenu(event,${i})">
        <span class="material-symbols-rounded">more_vert</span>
      </div>`;
    c.appendChild(el);
  });
}

// ── Song context menu
function showSongMenu(e, index) {
  e.stopPropagation();
  const song   = getFilteredSongs()[index];
  const isFav  = state.favourites.includes(song.id);
  document.getElementById('song-menu')?.remove();
  const menu = document.createElement('div');
  menu.id = 'song-menu';
  menu.className = 'context-menu';
  menu.innerHTML = `
    <div class="cm-item" onclick="playTrack(${index});closeMenu()"><span class="material-symbols-rounded">play_arrow</span> Play</div>
    <div class="cm-item" onclick="toggleFavFromMenu('${song.id}');closeMenu()">
      <span class="material-symbols-rounded">${isFav ? 'favorite' : 'favorite_border'}</span> ${isFav ? 'Unfavourite' : 'Favourite'}
    </div>
    <div class="cm-item" onclick="addToPlaylist(${index});closeMenu()"><span class="material-symbols-rounded">playlist_add</span> Add to Playlist</div>
    <div class="cm-item" onclick="shareSong(${index});closeMenu()"><span class="material-symbols-rounded">share</span> Share</div>
    <div class="cm-item danger" onclick="trashSong(${index});closeMenu()"><span class="material-symbols-rounded">delete</span> Remove</div>`;
  const rect = e.target.getBoundingClientRect();
  menu.style.top   = Math.min(rect.bottom + 4, window.innerHeight - 220) + 'px';
  menu.style.right = '12px';
  document.body.appendChild(menu);
  setTimeout(() => document.addEventListener('click', closeMenu, { once:true }), 10);
}

function closeMenu() { document.getElementById('song-menu')?.remove(); }

function toggleFavFromMenu(id) {
  const idx = state.favourites.indexOf(id);
  if (idx >= 0) state.favourites.splice(idx,1);
  else state.favourites.unshift(id);
  dbPut('meta', { key:'favourites', value: state.favourites });
  renderSongs();
}

async function trashSong(index) {
  const song = getFilteredSongs()[index];
  await dbPut('trash', song);
  await dbDelete('songs', song.id);
  state.songs = state.songs.filter(s => s.id !== song.id);
  state.trash.push(song);
  renderSongs();
  showToast('Moved to trash');
}

async function shareSong(index) {
  const songs = getFilteredSongs();
  const song  = songs[index] || songs[state.currentIndex];
  if (!song) return;
  if (navigator.share) {
    try { await navigator.share({ title: song.name, text: `${song.name} — ${song.artist}` }); }
    catch(e) {}
  } else {
    showToast('Share not supported on this browser');
  }
}

// ── Albums
function renderAlbums() {
  const c = document.getElementById('albums-grid');
  if (!state.songs.length) {
    c.innerHTML = `<div class="empty-state"><span class="material-symbols-rounded">album</span><p>No albums found.</p></div>`;
    return;
  }
  const albums = {};
  state.songs.forEach(s => {
    if (!albums[s.album]) albums[s.album] = { name:s.album, artist:s.artist, count:0, art:s.artworkUrl };
    albums[s.album].count++;
  });
  const isGrid = state.settings.albumGridView;
  c.className = isGrid ? 'grid-container' : 'list-container';
  c.innerHTML = Object.values(albums).sort((a,b)=>a.name.localeCompare(b.name)).map(a => isGrid
    ? `<div class="grid-item" onclick="filterByAlbum('${esc(a.name)}')">
        <div class="grid-item-icon">${a.art ? `<img src="${a.art}" style="width:100%;height:100%;object-fit:cover;border-radius:8px">` : `<span class="material-symbols-rounded">album</span>`}</div>
        <div class="grid-title">${esc(a.name)}</div>
        <div class="grid-subtitle">${a.count} songs</div>
       </div>`
    : `<div class="list-item" onclick="filterByAlbum('${esc(a.name)}')">
        <div class="item-icon">${a.art ? `<img src="${a.art}" style="width:100%;height:100%;object-fit:cover;border-radius:6px">` : `<span class="material-symbols-rounded">album</span>`}</div>
        <div class="item-info"><div class="item-title">${esc(a.name)}</div><div class="item-subtitle">${esc(a.artist)} · ${a.count} songs</div></div>
       </div>`
  ).join('');
}

function filterByAlbum(album) { showFilteredSongs(album, state.songs.filter(s=>s.album===album), 'albums'); }

// ── Artists
function renderArtists() {
  const c = document.getElementById('artists-grid');
  if (!state.songs.length) {
    c.innerHTML = `<div class="empty-state"><span class="material-symbols-rounded">mic</span><p>No artists found.</p></div>`;
    return;
  }
  const artists = {};
  state.songs.forEach(s => {
    if (!artists[s.artist]) artists[s.artist] = { name:s.artist, count:0, art:s.artworkUrl };
    artists[s.artist].count++;
  });
  c.innerHTML = Object.values(artists).sort((a,b)=>a.name.localeCompare(b.name)).map(a =>
    `<div class="grid-item" onclick="filterByArtist('${esc(a.name)}')">
      <div class="grid-item-icon" style="border-radius:50%">${a.art ? `<img src="${a.art}" style="width:100%;height:100%;object-fit:cover;border-radius:50%">` : `<span class="material-symbols-rounded">person</span>`}</div>
      <div class="grid-title">${esc(a.name)}</div>
      <div class="grid-subtitle">${a.count} songs</div>
     </div>`
  ).join('');
}

function filterByArtist(artist) { showFilteredSongs(artist, state.songs.filter(s=>s.artist===artist), 'artists'); }

function showFilteredSongs(title, songs, backPage) {
  document.getElementById('header-title').textContent = title;
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.getElementById('page-songs').classList.add('active');
  document.getElementById('search-bar').style.display = 'none';
  const c = document.getElementById('songs-list');
  c.innerHTML = `<button class="back-btn" onclick="showPage('${backPage}')"><span class="material-symbols-rounded">arrow_back</span> Back</button>`;
  songs.forEach((song,i) => {
    const idx = state.songs.indexOf(song);
    const el  = document.createElement('div');
    el.className = 'list-item';
    el.innerHTML = `
      <div class="item-icon">${song.artworkUrl ? `<img src="${song.artworkUrl}" style="width:100%;height:100%;object-fit:cover;border-radius:6px">` : `<span class="material-symbols-rounded">music_note</span>`}</div>
      <div class="item-info" onclick="playTrack(${idx})">
        <div class="item-title">${esc(song.name)}</div>
        <div class="item-subtitle">${esc(song.artist)}${song.duration ? ' · ' + fmt(song.duration) : ''}</div>
      </div>
      <div class="item-action" onclick="showSongMenu(event,${idx})"><span class="material-symbols-rounded">more_vert</span></div>`;
    c.appendChild(el);
  });
}

// ── Playlists
function renderPlaylists() {
  const c = document.getElementById('playlists-list');
  c.innerHTML = `<div style="display:flex;justify-content:flex-end;margin-bottom:14px"><button class="primary-btn" onclick="createPlaylist()"><span class="material-symbols-rounded">add</span> New Playlist</button></div>`;

  // Favourites playlist (built-in)
  const favSongs = state.songs.filter(s => state.favourites.includes(s.id));
  const favEl = document.createElement('div');
  favEl.className = 'list-item';
  favEl.innerHTML = `
    <div class="item-icon" style="background:rgba(187,134,252,.15)"><span class="material-symbols-rounded" style="color:var(--primary)">favorite</span></div>
    <div class="item-info" onclick="showFilteredSongs('Favourites', ${JSON.stringify([])}, 'playlists')">
      <div class="item-title">Favourites</div>
      <div class="item-subtitle">${favSongs.length} songs</div>
    </div>`;
  favEl.querySelector('.item-info').onclick = () => showFilteredSongs('Favourites', favSongs, 'playlists');
  c.appendChild(favEl);

  if (!state.playlists.length) return;
  state.playlists.forEach(pl => {
    const el = document.createElement('div');
    el.className = 'list-item';
    el.innerHTML = `
      <div class="item-icon"><span class="material-symbols-rounded">queue_music</span></div>
      <div class="item-info" onclick="openPlaylist('${pl.id}')">
        <div class="item-title">${esc(pl.name)}</div>
        <div class="item-subtitle">${pl.songs.length} songs</div>
      </div>
      <div class="item-action" onclick="deletePlaylist('${pl.id}')"><span class="material-symbols-rounded">delete</span></div>`;
    c.appendChild(el);
  });
}

async function createPlaylist() {
  const name = prompt('Playlist name:');
  if (!name) return;
  const pl = { id: Date.now().toString(), name, songs: [] };
  await dbPut('playlists', pl);
  state.playlists.push(pl);
  renderPlaylists();
}

function openPlaylist(id) {
  const pl    = state.playlists.find(p => p.id === id);
  const songs = pl.songs.map(sid => state.songs.find(s => s.id === sid)).filter(Boolean);
  showFilteredSongs(pl.name, songs, 'playlists');
}

async function addToPlaylist(songIndex) {
  if (!state.playlists.length) { showToast('Create a playlist first'); return; }
  const song   = getFilteredSongs()[songIndex];
  const names  = state.playlists.map((p,i) => `${i+1}. ${p.name}`).join('\n');
  const choice = prompt(`Add to playlist:\n${names}\nEnter number:`);
  const idx    = parseInt(choice) - 1;
  if (isNaN(idx) || !state.playlists[idx]) return;
  if (!state.playlists[idx].songs.includes(song.id)) {
    state.playlists[idx].songs.push(song.id);
    await dbPut('playlists', state.playlists[idx]);
    showToast(`Added to ${state.playlists[idx].name}`);
  } else {
    showToast('Already in playlist');
  }
}

async function deletePlaylist(id) {
  if (!confirm('Delete this playlist?')) return;
  await dbDelete('playlists', id);
  state.playlists = state.playlists.filter(p => p.id !== id);
  renderPlaylists();
}

// ── Settings
function renderSettings() {
  const s = state.settings;
  document.getElementById('settings-content').innerHTML = `

    <div class="settings-block">
      <div class="settings-section-title">Library</div>
      <div class="settings-row">
        <div class="settings-label"><span class="material-symbols-rounded">sort</span> Sort By</div>
        <select class="settings-select" onchange="changeSortBy(this.value)">
          <option value="name"   ${s.sortBy==='name'  ?'selected':''}>Name</option>
          <option value="artist" ${s.sortBy==='artist'?'selected':''}>Artist</option>
          <option value="album"  ${s.sortBy==='album' ?'selected':''}>Album</option>
          <option value="recent" ${s.sortBy==='recent'?'selected':''}>Recently Played</option>
          <option value="plays"  ${s.sortBy==='plays' ?'selected':''}>Most Played</option>
        </select>
      </div>
      <div class="settings-row">
        <div class="settings-label"><span class="material-symbols-rounded">grid_view</span> Album Grid View</div>
        <label class="toggle"><input type="checkbox" ${s.albumGridView?'checked':''} onchange="toggleAlbumGrid(this.checked)"><span class="toggle-track"></span></label>
      </div>
    </div>

    <div class="settings-block">
      <div class="settings-section-title">Tabs</div>
      ${['songs','albums','artists','playlists'].map(tab=>`
      <div class="settings-row">
        <div class="settings-label"><span class="material-symbols-rounded">${tabIcon(tab)}</span> ${cap(tab)}</div>
        <label class="toggle"><input type="checkbox" ${!s.hiddenTabs.includes(tab)?'checked':''} onchange="toggleTab('${tab}',this.checked)"><span class="toggle-track"></span></label>
      </div>`).join('')}
    </div>

    <div class="settings-block">
      <div class="settings-section-title">Playback</div>
      <div class="settings-row">
        <div class="settings-label"><span class="material-symbols-rounded">speed</span> Playback Speed</div>
        <div style="display:flex;align-items:center;gap:10px">
          <span id="speed-label" style="font-size:13px;color:var(--on-muted)">${s.playbackSpeed||1}x</span>
          <input type="range" min="0.5" max="2" step="0.25" value="${s.playbackSpeed||1}"
            oninput="changeSpeed(this.value)"
            style="width:100px;accent-color:var(--primary)">
        </div>
      </div>
    </div>

    <div class="settings-block">
      <div class="settings-section-title">Appearance</div>
      <div class="settings-row">
        <div class="settings-label"><span class="material-symbols-rounded">palette</span> Theme</div>
        <div class="theme-pills">
          <button class="theme-pill ${s.theme==='dark'  ?'active':''}" onclick="applyTheme('dark')">Dark</button>
          <button class="theme-pill ${s.theme==='amoled'?'active':''}" onclick="applyTheme('amoled')">AMOLED</button>
          <button class="theme-pill ${s.theme==='light' ?'active':''}" onclick="applyTheme('light')">Light</button>
        </div>
      </div>
    </div>

    <div class="settings-block">
      <div class="settings-section-title">Region</div>
      <div class="settings-row">
        <div class="settings-label"><span class="material-symbols-rounded">language</span> Language</div>
        <select class="settings-select" onchange="changeLang(this.value)">
          <option value="en" ${s.language==='en'?'selected':''}>English</option>
          <option value="ta" ${s.language==='ta'?'selected':''}>Tamil</option>
          <option value="hi" ${s.language==='hi'?'selected':''}>Hindi</option>
          <option value="te" ${s.language==='te'?'selected':''}>Telugu</option>
          <option value="ml" ${s.language==='ml'?'selected':''}>Malayalam</option>
        </select>
      </div>
    </div>

    <div class="settings-block">
      <div class="settings-section-title">Storage</div>
      <div class="settings-row" onclick="rescanArtwork()" style="cursor:pointer">
        <div class="settings-label"><span class="material-symbols-rounded">image_search</span> Rescan Artwork</div>
        <span class="material-symbols-rounded" style="color:var(--on-muted);font-size:18px">chevron_right</span>
      </div>
      <div class="settings-row" onclick="showTrash()" style="cursor:pointer">
        <div class="settings-label"><span class="material-symbols-rounded">delete</span> Manage Trash</div>
        <span class="settings-badge">${state.trash.length}</span>
      </div>
    </div>

    <div class="settings-block">
      <div class="settings-section-title">Your Stats</div>
      <div class="settings-row" onclick="showRewind()" style="cursor:pointer">
        <div class="settings-label"><span class="material-symbols-rounded">bar_chart</span> Rewind</div>
        <span class="material-symbols-rounded" style="color:var(--primary);font-size:18px">chevron_right</span>
      </div>
    </div>

    <div class="settings-block">
      <div class="settings-section-title">Support</div>
      <div class="settings-row" onclick="sendFeedback()" style="cursor:pointer">
        <div class="settings-label"><span class="material-symbols-rounded">feedback</span> Send Feedback</div>
        <span class="material-symbols-rounded" style="color:var(--on-muted);font-size:18px">chevron_right</span>
      </div>
      <div class="settings-row">
        <div class="settings-label"><span class="material-symbols-rounded">info</span> Version</div>
        <span style="color:var(--on-muted);font-size:13px">4.0.0</span>
      </div>
    </div>`;
}

function changeSortBy(v)      { state.settings.sortBy = v; saveSettings(); renderSongs(); }
function toggleAlbumGrid(v)   { state.settings.albumGridView = v; saveSettings(); }
function changeLang(v)        { state.settings.language = v; saveSettings(); showToast('Language updated'); }
function toggleTab(tab, show) {
  if (show) state.settings.hiddenTabs = state.settings.hiddenTabs.filter(t=>t!==tab);
  else if (!state.settings.hiddenTabs.includes(tab)) state.settings.hiddenTabs.push(tab);
  saveSettings(); updateHiddenTabs();
}
function updateHiddenTabs() {
  document.querySelectorAll('.nav-item[data-page]').forEach(el => {
    el.style.display = state.settings.hiddenTabs.includes(el.dataset.page) ? 'none' : '';
  });
}

// ── Trash
function showTrash() {
  if (!state.trash.length) { showToast('Trash is empty'); return; }
  const modal = document.getElementById('modal');
  modal.innerHTML = `
    <div class="modal-box">
      <div class="modal-header">
        <h3>Trash (${state.trash.length})</h3>
        <button onclick="closeModal()"><span class="material-symbols-rounded">close</span></button>
      </div>
      <div class="modal-body">
        ${state.trash.map((s,i)=>`
          <div class="list-item">
            <div class="item-info"><div class="item-title">${esc(s.name)}</div><div class="item-subtitle">${esc(s.artist)}</div></div>
            <button class="icon-btn" onclick="restoreSong(${i})"><span class="material-symbols-rounded">restore</span></button>
            <button class="icon-btn" onclick="permanentDelete(${i})"><span class="material-symbols-rounded">delete_forever</span></button>
          </div>`).join('')}
        <button class="danger-btn" style="margin-top:16px" onclick="emptyTrash()">Empty Trash</button>
      </div>
    </div>`;
  modal.classList.add('open');
}

async function restoreSong(i) {
  const song = state.trash[i];
  await dbPut('songs', song);
  await dbDelete('trash', song.id);
  state.songs.push({ ...song, url: URL.createObjectURL(song.file) });
  state.trash.splice(i,1);
  closeModal(); showToast('Song restored');
}
async function permanentDelete(i) {
  await dbDelete('trash', state.trash[i].id);
  state.trash.splice(i,1);
  closeModal(); showToast('Permanently deleted');
}
async function emptyTrash() {
  for (const s of state.trash) await dbDelete('trash', s.id);
  state.trash = [];
  closeModal(); showToast('Trash emptied');
}

// ── REWIND ────────────────────────────────────
async function showRewind() {
  const modal = document.getElementById('modal');
  modal.innerHTML = `<div class="modal-box rewind-box"><div class="modal-header"><h3>🎵 Rewind</h3><button onclick="closeModal()"><span class="material-symbols-rounded">close</span></button></div><div class="modal-body" id="rewind-body"><div class="rewind-loading">Loading your stats...</div></div></div>`;
  modal.classList.add('open');

  const log = await getPlaylog();

  // Period filter buttons
  const periods = ['Week','Month','Year','All time'];
  let activePeriod = 'Week';

  function renderRewind(period) {
    activePeriod = period;
    const now    = Date.now();
    const cutoff = {
      'Week':     now - 7  * 86400000,
      'Month':    now - 30 * 86400000,
      'Year':     now - 365* 86400000,
      'All time': 0
    }[period];

    const filtered = log.filter(e => e.ts >= cutoff);

    // ── Stats
    const totalPlays   = filtered.length;
    const totalSecs    = filtered.reduce((a,e) => a + (e.duration||0), 0);
    const totalMins    = Math.floor(totalSecs / 60);
    const totalHrs     = (totalSecs / 3600).toFixed(1);

    // Streak calculation (unique days with plays)
    const days = [...new Set(log.map(e => new Date(e.ts).toDateString()))].sort();
    let streak = 0, maxStreak = 0, cur = 0;
    for (let i = 0; i < days.length; i++) {
      if (i === 0) { cur = 1; }
      else {
        const diff = (new Date(days[i]) - new Date(days[i-1])) / 86400000;
        cur = diff === 1 ? cur + 1 : 1;
      }
      maxStreak = Math.max(maxStreak, cur);
    }
    // Current streak — check if today or yesterday is in log
    const todayStr = new Date().toDateString();
    const ystrdStr = new Date(Date.now()-86400000).toDateString();
    const recentDays = [...new Set(log.map(e => new Date(e.ts).toDateString()))];
    if (recentDays.includes(todayStr) || recentDays.includes(ystrdStr)) {
      streak = cur;
    }

    // ── Top Songs
    const songCounts = {};
    filtered.forEach(e => { songCounts[e.songId] = (songCounts[e.songId]||0) + 1; });
    const topSongs = Object.entries(songCounts)
      .sort((a,b) => b[1]-a[1]).slice(0,5)
      .map(([id, count]) => ({ song: state.songs.find(s=>s.id===id), count }))
      .filter(x => x.song);

    // ── Top Artists
    const artistCounts = {};
    filtered.forEach(e => { artistCounts[e.artistId] = (artistCounts[e.artistId]||0) + 1; });
    const topArtists = Object.entries(artistCounts)
      .sort((a,b) => b[1]-a[1]).slice(0,5)
      .map(([name, count]) => ({ name, count }));

    // ── Top Albums
    const albumCounts = {};
    filtered.forEach(e => { albumCounts[e.albumId] = (albumCounts[e.albumId]||0) + 1; });
    const topAlbums = Object.entries(albumCounts)
      .sort((a,b) => b[1]-a[1]).slice(0,5)
      .map(([name, count]) => ({ name, count }));

    // ── Daily listening breakdown (last 7 days always shown in bar chart)
    const dailyMap = {};
    const last7 = Array.from({length:7}, (_,i) => {
      const d = new Date(Date.now() - i*86400000);
      return d.toDateString();
    }).reverse();
    log.forEach(e => {
      const d = new Date(e.ts).toDateString();
      if (last7.includes(d)) dailyMap[d] = (dailyMap[d]||0) + 1;
    });
    const maxDay = Math.max(1, ...last7.map(d => dailyMap[d]||0));

    const body = document.getElementById('rewind-body');
    body.innerHTML = `
      <!-- Period tabs -->
      <div class="rewind-periods">
        ${periods.map(p => `<button class="rewind-period ${p===period?'active':''}" onclick="renderRewindPeriod('${p}')">${p}</button>`).join('')}
      </div>

      <!-- Stat cards -->
      <div class="rewind-stats">
        <div class="rstat">
          <div class="rstat-val">${totalPlays}</div>
          <div class="rstat-lbl">Plays</div>
        </div>
        <div class="rstat">
          <div class="rstat-val">${totalMins < 60 ? totalMins+'m' : totalHrs+'h'}</div>
          <div class="rstat-lbl">Listened</div>
        </div>
        <div class="rstat">
          <div class="rstat-val">${streak}</div>
          <div class="rstat-lbl">Day Streak</div>
        </div>
        <div class="rstat">
          <div class="rstat-val">${maxStreak}</div>
          <div class="rstat-lbl">Best Streak</div>
        </div>
      </div>

      <!-- Daily bar chart -->
      <div class="rewind-section">
        <div class="rewind-section-title">Last 7 Days</div>
        <div class="rewind-bars">
          ${last7.map(d => {
            const count = dailyMap[d]||0;
            const pct   = Math.round((count/maxDay)*100);
            const label = new Date(d).toLocaleDateString('en',{weekday:'short'});
            return `<div class="rbar-col">
              <div class="rbar-count">${count||''}</div>
              <div class="rbar-wrap"><div class="rbar-fill ${count>0?'active':''}" style="height:${pct}%"></div></div>
              <div class="rbar-lbl">${label}</div>
            </div>`;
          }).join('')}
        </div>
      </div>

      <!-- Top Songs -->
      ${topSongs.length ? `
      <div class="rewind-section">
        <div class="rewind-section-title">Top Songs</div>
        ${topSongs.map((x,i) => `
          <div class="rewind-row" onclick="playTrack(state.songs.indexOf(x.song))">
            <div class="rewind-rank">${i+1}</div>
            <div class="rewind-art">
              ${x.song.artworkUrl
                ? `<img src="${x.song.artworkUrl}" style="width:100%;height:100%;object-fit:cover;border-radius:6px">`
                : `<span class="material-symbols-rounded">music_note</span>`}
            </div>
            <div class="rewind-info">
              <div class="rewind-name">${esc(x.song.name)}</div>
              <div class="rewind-sub">${esc(x.song.artist)}</div>
            </div>
            <div class="rewind-count">${x.count} plays</div>
          </div>`).join('')}
      </div>` : ''}

      <!-- Top Artists -->
      ${topArtists.length ? `
      <div class="rewind-section">
        <div class="rewind-section-title">Top Artists</div>
        ${topArtists.map((x,i) => `
          <div class="rewind-row">
            <div class="rewind-rank">${i+1}</div>
            <div class="rewind-art" style="border-radius:50%;background:rgba(187,134,252,.1)">
              <span class="material-symbols-rounded" style="color:var(--primary)">person</span>
            </div>
            <div class="rewind-info">
              <div class="rewind-name">${esc(x.name)}</div>
            </div>
            <div class="rewind-count">${x.count} plays</div>
          </div>`).join('')}
      </div>` : ''}

      <!-- Top Albums -->
      ${topAlbums.length ? `
      <div class="rewind-section">
        <div class="rewind-section-title">Top Albums</div>
        ${topAlbums.map((x,i) => {
          const art = state.songs.find(s=>s.album===x.name)?.artworkUrl;
          return `<div class="rewind-row">
            <div class="rewind-rank">${i+1}</div>
            <div class="rewind-art">
              ${art ? `<img src="${art}" style="width:100%;height:100%;object-fit:cover;border-radius:6px">` : `<span class="material-symbols-rounded">album</span>`}
            </div>
            <div class="rewind-info">
              <div class="rewind-name">${esc(x.name)}</div>
            </div>
            <div class="rewind-count">${x.count} plays</div>
          </div>`;
        }).join('')}
      </div>` : ''}

      ${!totalPlays ? `<div class="empty-state" style="padding:40px 0"><span class="material-symbols-rounded">bar_chart</span><p>No listening data yet.<br>Start playing music to see your stats.</p></div>` : ''}
    `;
  }

  // Expose to inline onclick
  window.renderRewindPeriod = renderRewind;
  renderRewind('Week');
}

// ── REWIND ────────────────────────────────────

function sendFeedback() {
  window.location.href = 'mailto:feedback@xoanon.app?subject=XOANON%20Music%20Feedback&body=Version%3A%204.0.0%0A%0A';
}

function closeModal() { document.getElementById('modal').classList.remove('open'); }

// ── Helpers
function fmt(s) {
  if (!s || isNaN(s)) return '0:00';
  return `${Math.floor(s/60)}:${Math.floor(s%60).toString().padStart(2,'0')}`;
}
function esc(str) {
  return String(str||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function cap(s)      { return s.charAt(0).toUpperCase() + s.slice(1); }
function tabIcon(t)  { return {songs:'music_note',albums:'album',artists:'person',playlists:'queue_music'}[t]||'tab'; }
function showToast(msg, dur=2500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), dur);
}
function renderAll() { renderSongs(); renderAlbums(); renderArtists(); renderPlaylists(); }
