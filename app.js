'use strict';

const TYPE_LABEL = { movie: 'Movie', show: 'Show', anime: 'Anime', game: 'Game' };
const GROUP_LABEL = { movie: 'Movies', show: 'Shows', anime: 'Anime', game: 'Games' };
const $ = (id) => document.getElementById(id);

// deleted: id → when it was removed; orderUpdatedAt: when the ranking order last changed.
// Both exist so two devices can merge their lists without losing edits (see sync below).
const state = { items: [], deleted: {}, orderUpdatedAt: '', filter: 'all', sort: 'rank' };
const nowIso = () => new Date().toISOString();
const touchOrder = () => { state.orderUpdatedAt = nowIso(); };

// ---------- helpers ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const fmtScore = (n) => (n === null || n === undefined ? '' : Number.isInteger(n) ? String(n) : n.toFixed(1));
const poster = (it, cls = '') =>
  it.image
    ? `<img class="${cls}" src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : `<div class="noimg ${cls}">${{ movie: '🎬', show: '📺', anime: '🌸', game: '🎮' }[it.type] || '?'}</div>`;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2200);
}

// ---------- persistence ----------
// The phone build sets window.RANKINGS_STANDALONE: no server, the list lives in this browser's storage.
const STANDALONE = !!window.RANKINGS_STANDALONE;
const STORE_KEY = 'myRankings.v1';
const TYPES = ['movie', 'show', 'anime', 'game'];

// Same rules as cleanItem() in server.js — keep them in step.
function cleanItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const type = TYPES.includes(raw.type) ? raw.type : null;
  const title = str(raw.title, 300).trim();
  if (!type || !title || typeof raw.id !== 'string') return null;
  let rating = null;
  if (raw.rating !== null && raw.rating !== undefined && raw.rating !== '') {
    const n = Number(raw.rating);
    if (Number.isFinite(n)) rating = Math.min(10, Math.max(0, Math.round(n * 2) / 2));
  }
  return {
    id: str(raw.id, 200),
    key: str(raw.key, 200),
    type,
    title,
    year: str(String(raw.year ?? ''), 20),
    image: /^https:\/\//.test(raw.image || '') ? str(raw.image, 1000) : '',
    subtitle: str(raw.subtitle, 300),
    link: /^https:\/\//.test(raw.link || '') ? str(raw.link, 1000) : '',
    partOf: str(raw.partOf, 300).trim(),
    partOfId: raw.partOfId !== raw.id ? str(raw.partOfId, 200) : '',
    rating,
    description: str(raw.description, 20000),
    addedAt: str(raw.addedAt, 40),
    updatedAt: str(raw.updatedAt, 40),
  };
}

// Same rules as cleanDeleted() in server.js. Tombstones older than a year are dropped.
function cleanDeleted(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const cutoff = new Date(Date.now() - 365 * 864e5).toISOString();
  for (const [id, t] of Object.entries(raw).slice(0, 20000)) {
    if (typeof t === 'string' && id.length <= 200 && t.length <= 40 && t > cutoff) out[id] = t;
  }
  return out;
}

function setData(data) {
  state.items = (data.items || []).map(cleanItem).filter(Boolean);
  state.deleted = cleanDeleted(data.deleted);
  state.orderUpdatedAt = typeof data.orderUpdatedAt === 'string' ? data.orderUpdatedAt.slice(0, 40) : '';
}
const dataPayload = () => ({ items: state.items, deleted: state.deleted, orderUpdatedAt: state.orderUpdatedAt });

async function load() {
  if (STANDALONE) {
    try {
      setData(JSON.parse(localStorage.getItem(STORE_KEY) || '{}'));
    } catch {
      setData({});
    }
    navigator.storage?.persist?.(); // ask the browser not to clear the list when space runs low
  } else {
    const res = await fetch('/api/list');
    setData(await res.json());
  }
  render();
  syncNow();
}

// Save on this device, then (if sync is on) send the change to the other devices.
function save() {
  persistLocal();
  scheduleSync();
}

let saveChain = Promise.resolve();
function persistLocal() {
  const snapshot = JSON.stringify(dataPayload());
  if (STANDALONE) {
    try {
      localStorage.setItem(STORE_KEY, snapshot);
    } catch (e) {
      toast('Could not save — your phone may be out of storage');
      console.error(e);
    }
    return;
  }
  saveChain = saveChain.then(async () => {
    try {
      const res = await fetch('/api/list', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: snapshot });
      if (!res.ok) throw new Error((await res.json()).error || res.status);
    } catch (e) {
      toast('Could not save — is the app still running?');
      console.error(e);
    }
  });
}

// ---------- list rendering ----------
function render() {
  const list = $('list');
  const typeRank = {};
  const counters = { movie: 0, show: 0, anime: 0, game: 0 };
  state.items.forEach((it, i) => {
    typeRank[it.id] = { overall: i + 1, inType: ++counters[it.type] };
  });

  let rows = state.items.filter((it) => state.filter === 'all' || it.type === state.filter);
  if (state.sort === 'score') {
    rows = [...rows].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || typeRank[a.id].overall - typeRank[b.id].overall);
  }

  const draggable = state.sort === 'rank';
  $('hint').textContent = draggable
    ? (matchMedia('(pointer: coarse)').matches
        ? 'Tap a title to edit its score, notes, or rank #.'
        : 'Drag rows to re-order your ranking. Click a row to edit its score and notes.')
    : 'Sorted by score. Switch back to "My ranking" to re-order.';

  list.innerHTML = rows
    .map((it) => {
      const r = typeRank[it.id];
      const big = state.filter === 'all' ? r.overall : r.inType;
      const small = state.filter === 'all' ? `#${r.inType} ${GROUP_LABEL[it.type]}` : `#${r.overall} overall`;
      return `<li class="row" data-id="${esc(it.id)}" data-type="${it.type}" draggable="${draggable}">
        <div class="rank"><b>${big}</b><small>${esc(small)}</small></div>
        ${poster(it)}
        <div>
          <div class="t">${esc(it.title)}</div>
          <div class="meta"><span class="badge">${TYPE_LABEL[it.type]}</span>${it.year ? `<span>${esc(it.year)}</span>` : ''}${
            partOfTitle(it) ? `<span class="partof">· Part of <b>${esc(partOfTitle(it))}</b></span>` : ''}</div>
          ${it.description ? `<div class="desc">${esc(it.description)}</div>` : ''}
        </div>
        ${it.rating === null || it.rating === undefined
          ? '<div class="score none">–</div>'
          : `<div class="score">${fmtScore(it.rating)}<small>/10</small></div>`}
      </li>`;
    })
    .join('');

  $('empty').hidden = rows.length > 0;
  if (!rows.length && state.items.length) {
    $('empty').innerHTML = `<p>No ${GROUP_LABEL[state.filter].toLowerCase()} yet.</p><p>Search above to add one.</p>`;
  } else if (!state.items.length) {
    $('empty').innerHTML = '<p>Your list is empty.</p><p>Search for something above to add your first title.</p>';
  }
}

$('filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]');
  if (!b) return;
  state.filter = b.dataset.f;
  document.querySelectorAll('#filters .chip').forEach((c) => c.classList.toggle('on', c === b));
  render();
});
$('sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  render();
});
$('list').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (row) openEditor(state.items.find((i) => i.id === row.dataset.id), 'edit');
});

// ---------- drag to re-order ----------
let dragId = null;
$('list').addEventListener('dragstart', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  dragId = row.dataset.id;
  row.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragId);
});
$('list').addEventListener('dragend', () => {
  dragId = null;
  document.querySelectorAll('.row').forEach((r) => r.classList.remove('dragging', 'drop-before', 'drop-after'));
});
$('list').addEventListener('dragover', (e) => {
  const row = e.target.closest('.row');
  if (!dragId || !row) return;
  e.preventDefault();
  const before = e.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2;
  document.querySelectorAll('.row').forEach((r) => r.classList.remove('drop-before', 'drop-after'));
  if (row.dataset.id !== dragId) row.classList.add(before ? 'drop-before' : 'drop-after');
});
$('list').addEventListener('drop', (e) => {
  const row = e.target.closest('.row');
  if (!dragId || !row || row.dataset.id === dragId) return;
  e.preventDefault();
  const before = e.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2;
  const from = state.items.findIndex((i) => i.id === dragId);
  const [moved] = state.items.splice(from, 1);
  let to = state.items.findIndex((i) => i.id === row.dataset.id);
  if (!before) to += 1;
  state.items.splice(to, 0, moved);
  touchOrder();
  render();
  save();
});

// ---------- search ----------
let searchTimer = null;
let searchCtl = null;
let lastResults = [];

function runSearch() {
  const q = $('q').value.trim();
  const box = $('results');
  clearTimeout(searchTimer);
  if (!q) { box.hidden = true; return; }
  searchTimer = setTimeout(async () => {
    searchCtl?.abort();
    searchCtl = new AbortController();
    box.hidden = false;
    box.innerHTML = '<div class="res-msg">Searching…</div>';
    try {
      let data;
      if (STANDALONE) {
        data = await phoneSearch(q, $('qtype').value, searchCtl.signal);
      } else {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&type=${$('qtype').value}`, { signal: searchCtl.signal });
        data = await res.json();
      }
      if (searchCtl.signal.aborted) return;
      renderResults(data.results || [], data.errors || [], q);
    } catch (e) {
      if (e.name !== 'AbortError') box.innerHTML = '<div class="res-msg">Search failed. Check your internet connection.</div>';
    }
  }, 300);
}

// ---------- phone search (straight from the browser, no server) ----------
// IMDb blocks browser requests, so movies and games come from Wikipedia here.
async function getJson(url, signal, init = {}) {
  const res = await fetch(url, { ...init, signal });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

async function searchWikipedia(q, template, signal) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', origin: '*',
    generator: 'search', gsrsearch: `${q} hastemplate:"${template}"`, gsrlimit: '8',
    prop: 'pageimages|description', piprop: 'thumbnail', pithumbsize: '240', pilicense: 'any',
  });
  const data = await getJson(`https://en.wikipedia.org/w/api.php?${params}`, signal);
  return (data.query?.pages || [])
    .sort((a, b) => a.index - b.index)
    .map((p) => {
      const desc = p.description || '';
      const type = /video game/i.test(desc) || template.includes('video game')
        ? 'game'
        : /\banime\b|japanese animated/i.test(desc) ? 'anime' : 'movie';
      return {
        key: `wiki:${p.pageid}`,
        type,
        title: p.title.replace(/\s*\((?:[^)]*\b(?:film|video game|movie)\b[^)]*|\d{4})\)$/i, ''),
        year: (desc.match(/\b(18|19|20)\d{2}\b/) || [''])[0],
        image: p.thumbnail?.source || '',
        subtitle: desc,
        link: `https://en.wikipedia.org/?curid=${p.pageid}`,
      };
    });
}

async function searchTvmazeDirect(q, signal) {
  const data = await getJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`, signal);
  return data.slice(0, 10).map(({ show }) => ({
    key: `tvmaze:${show.id}`,
    type: 'show',
    title: show.name,
    year: show.premiered ? show.premiered.slice(0, 4) : '',
    image: (show.image?.medium || '').replace(/^http:/, 'https:'),
    subtitle: [show.network?.name || show.webChannel?.name, (show.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · '),
    link: show.url || '',
  }));
}

// AniList's own order sometimes puts a loose match first; float exact / prefix title matches up.
// Same as byTitleMatch() in server.js.
function byTitleMatch(media, q) {
  const n = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const nq = n(q);
  const score = (m) => Math.min(...[m.title.english, m.title.romaji].map((t) => {
    const nt = n(t);
    return !nt ? 3 : nt === nq ? 0 : nt.startsWith(nq) ? 1 : nt.includes(nq) ? 2 : 3;
  }));
  return media.map((m, i) => [score(m), i, m]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

async function searchAnilistDirect(q, signal) {
  const query = `query($s:String){Page(perPage:10){media(search:$s,type:ANIME,sort:SEARCH_MATCH){
    id title{romaji english} seasonYear startDate{year} format episodes coverImage{large} siteUrl}}}`;
  const data = await getJson('https://graphql.anilist.co', signal, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { s: q } }),
  });
  const fmt = { TV: 'TV series', TV_SHORT: 'TV short', MOVIE: 'Movie', OVA: 'OVA', ONA: 'ONA', SPECIAL: 'Special' };
  return byTitleMatch(data.data?.Page?.media || [], q).map((m) => {
    const title = m.title.english || m.title.romaji;
    const alt = m.title.english && m.title.romaji !== m.title.english ? m.title.romaji : '';
    return {
      key: `anilist:${m.id}`,
      type: 'anime',
      title,
      year: String(m.seasonYear || m.startDate?.year || ''),
      image: m.coverImage?.large || '',
      subtitle: [alt, fmt[m.format] || m.format, m.episodes ? `${m.episodes} eps` : ''].filter(Boolean).join(' · '),
      link: m.siteUrl || '',
    };
  });
}

async function phoneSearch(q, type, signal) {
  const jobs = [];
  if (type === 'all' || type === 'movie') jobs.push(['Wikipedia', searchWikipedia(q, 'Infobox film', signal)]);
  if (type === 'all' || type === 'game') jobs.push(['Wikipedia', searchWikipedia(q, 'Infobox video game', signal)]);
  if (type === 'all' || type === 'show') jobs.push(['TVmaze', searchTvmazeDirect(q, signal)]);
  if (type === 'all' || type === 'anime') jobs.push(['AniList', searchAnilistDirect(q, signal)]);
  const settled = await Promise.allSettled(jobs.map((j) => j[1]));
  let results = [];
  const errors = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') results.push(...s.value);
    else if (s.reason?.name !== 'AbortError') errors.push(`${jobs[i][0]}: ${s.reason?.message || 'failed'}`);
  });
  // an anime film can come back from both Wikipedia and AniList — keep AniList's
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const anilist = new Set(results.filter((r) => r.key.startsWith('anilist:')).map((r) => norm(r.title) + r.year));
  results = results.filter((r) => !(r.key.startsWith('wiki:') && r.type === 'anime' && anilist.has(norm(r.title) + r.year)));
  if (type !== 'all') results = results.filter((r) => r.type === type || (type === 'movie' && r.key.startsWith('wiki:')));
  return { results, errors };
}

function renderResults(results, errors, q) {
  lastResults = results;
  const owned = new Map(state.items.filter((i) => i.key).map((i) => [i.key, i]));
  const groups = ['movie', 'show', 'anime', 'game']
    .map((t) => [t, results.filter((r) => r.type === t)])
    .filter(([, rs]) => rs.length);
  let html = groups
    .map(([t, rs]) => `<div class="res-group"><h3>${GROUP_LABEL[t]}</h3>${rs
      .map((r) => {
        const idx = results.indexOf(r);
        const have = owned.get(r.key);
        return `<button class="res" data-idx="${idx}" data-type="${r.type}">
          ${poster(r)}
          <div><div class="t">${esc(r.title)}${r.year ? ` <span class="muted">(${esc(r.year)})</span>` : ''}</div>
          <div class="s">${esc(r.subtitle)}</div></div>
          ${have ? `<span class="owned">In your list · #${state.items.indexOf(have) + 1}</span>` : ''}
        </button>`;
      })
      .join('')}</div>`)
    .join('');
  if (!groups.length) html = `<div class="res-msg">Nothing found for “${esc(q)}”.</div>`;
  if (errors.length) html += `<div class="res-msg">Some sources didn't answer: ${esc(errors.join('; '))}</div>`;
  html += `<button class="link res-manual" id="openManual">Can't find it? Add it yourself</button>`;
  $('results').innerHTML = html;
}

$('q').addEventListener('input', runSearch);
$('qtype').addEventListener('change', runSearch);
$('q').addEventListener('focus', () => { if ($('q').value.trim() && $('results').innerHTML) $('results').hidden = false; });
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('results').hidden = true;
  if (e.key === 'ArrowDown') { e.preventDefault(); $('results').querySelector('.res')?.focus(); }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.search-wrap')) $('results').hidden = true;
});
$('results').addEventListener('click', (e) => {
  if (e.target.id === 'openManual') {
    $('results').hidden = true;
    $('mTitle').value = $('q').value.trim();
    $('mYear').value = '';
    const t = $('qtype').value;
    $('mType').value = t === 'all' ? 'movie' : t;
    $('manual').showModal();
    return;
  }
  const b = e.target.closest('.res');
  if (!b) return;
  const r = lastResults[Number(b.dataset.idx)];
  $('results').hidden = true;
  const existing = state.items.find((i) => i.key === r.key);
  if (existing) openEditor(existing, 'edit');
  else openEditor({ ...r, id: uid(), rating: null, description: '' }, 'add');
});

// manual add
$('mCancel').addEventListener('click', () => $('manual').close());
$('manualForm').addEventListener('submit', () => {
  const title = $('mTitle').value.trim();
  if (!title) return;
  openEditor({
    id: uid(), key: '', type: $('mType').value, title, year: $('mYear').value.trim(),
    image: '', subtitle: 'Added by you', link: '', rating: null, description: '',
  }, 'add');
});

// ---------- editor ----------
let editing = null; // { item, mode }

function setScoreUI(val) {
  const out = $('edScoreOut');
  if (val === null || val === undefined) {
    out.textContent = '–';
    $('edScore').dataset.unset = '1';
    $('edScore').value = 5;
  } else {
    out.textContent = fmtScore(val);
    delete $('edScore').dataset.unset;
    $('edScore').value = val;
  }
}

function setTypeUI(type) {
  editing.type = type;
  $('editForm').dataset.type = type;
  $('edType').textContent = TYPE_LABEL[type];
  document.querySelectorAll('#edTypeSeg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.t === type);
    b.setAttribute('aria-checked', b.dataset.t === type);
  });
}
$('edTypeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-t]');
  if (b) setTypeUI(b.dataset.t);
});

// Title of the item this one is part of: the linked item's current title if it's in the list, else the typed text.
function partOfTitle(it) {
  const parent = it.partOfId && state.items.find((i) => i.id === it.partOfId);
  return parent ? parent.title : it.partOf || '';
}

function openEditor(item, mode) {
  editing = { item, mode };
  setTypeUI(item.type);
  $('edPartOf').value = partOfTitle(item);
  const seen = new Set();
  $('partOfList').innerHTML = state.items
    .filter((i) => i !== item && !seen.has(i.title.toLowerCase()) && seen.add(i.title.toLowerCase()))
    .map((i) => `<option value="${esc(i.title)}">${TYPE_LABEL[i.type]}${i.year ? ` · ${esc(i.year)}` : ''}</option>`)
    .join('');
  $('edImg').src = item.image || '';
  $('edTitle').textContent = item.title + (item.year ? ` (${item.year})` : '');
  $('edSub').textContent = item.subtitle || '';
  const pos = state.items.indexOf(item);
  const parts = state.items.filter((i) => i.partOfId === item.id).map((i) => i.title);
  $('edRank').textContent = mode === 'add'
    ? 'New — after saving you\'ll place it with a few quick head-to-heads.'
    : `Ranked #${pos + 1} overall${parts.length ? ` · Includes: ${parts.join(', ')}` : ''}`;
  setScoreUI(item.rating);
  $('edDesc').value = item.description || '';
  $('edPosWrap').hidden = mode === 'add';
  $('edPos').disabled = mode === 'add'; // a hidden, invalid number box would silently block Save
  $('edPos').value = mode === 'add' ? '' : pos + 1;
  $('edRemove').hidden = mode === 'add';
  $('edRerank').hidden = mode === 'add' || state.items.length < 2;
  $('edSave').textContent = mode === 'add' ? (state.items.length ? 'Save & rank it' : 'Save') : 'Save';
  $('editor').showModal();
  setTimeout(() => $('edDesc').focus(), 0);
}

$('edScore').addEventListener('input', (e) => setScoreUI(Number(e.target.value)));
$('edClearScore').addEventListener('click', () => setScoreUI(null));
$('edCancel').addEventListener('click', () => $('editor').close());

function readEditor() {
  const it = editing.item;
  it.type = editing.type;
  const partOf = $('edPartOf').value.trim();
  const parent = partOf && state.items.find((i) => i !== it && i.title.toLowerCase() === partOf.toLowerCase());
  it.partOf = parent ? parent.title : partOf;
  it.partOfId = parent ? parent.id : '';
  it.rating = $('edScore').dataset.unset ? null : Number($('edScore').value);
  it.description = $('edDesc').value.trim();
  it.updatedAt = new Date().toISOString();
}

$('editForm').addEventListener('submit', async () => {
  const { item, mode } = editing;
  readEditor();
  if (mode === 'add') {
    item.addedAt = item.updatedAt;
    const index = await placeByDuels(item, state.items);
    state.items.splice(index ?? state.items.length, 0, item);
    delete state.deleted[item.id];
    touchOrder();
    toast(`Added “${item.title}” at #${state.items.indexOf(item) + 1}`);
  } else {
    const from = state.items.indexOf(item);
    const to = Math.min(state.items.length, Math.max(1, Math.round(Number($('edPos').value) || from + 1))) - 1;
    if (to !== from) {
      state.items.splice(from, 1);
      state.items.splice(to, 0, item);
      touchOrder();
      toast(`Saved · moved to #${to + 1}`);
    } else {
      toast('Saved');
    }
  }
  render();
  save();
});

$('edRemove').addEventListener('click', () => {
  const { item } = editing;
  if (!confirm(`Remove “${item.title}” from your list?`)) return;
  state.items = state.items.filter((i) => i !== item);
  state.deleted[item.id] = nowIso();
  $('editor').close();
  render();
  save();
  toast('Removed');
});

$('edRerank').addEventListener('click', async () => {
  const { item } = editing;
  readEditor();
  $('editor').close();
  const oldIndex = state.items.indexOf(item);
  const others = state.items.filter((i) => i !== item);
  const index = await placeByDuels(item, others);
  if (index === null) { render(); save(); return; } // cancelled: keep old spot, keep edits
  others.splice(index, 0, item);
  state.items = others;
  touchOrder();
  render();
  save();
  const now = index + 1;
  toast(now === oldIndex + 1 ? `Still #${now}` : `Moved from #${oldIndex + 1} to #${now}`);
});

// ---------- head-to-head placement (binary insertion) ----------
// Resolves to the index in `others` where `item` belongs, or null if cancelled.
function placeByDuels(item, others) {
  return new Promise((resolve) => {
    if (!others.length) return resolve(0);
    let lo = 0;
    let hi = others.length;
    let asked = 0;
    const total = Math.ceil(Math.log2(others.length + 1));
    const dlg = $('duel');
    let done = false;

    const finish = (idx) => {
      if (done) return;
      done = true;
      dlg.removeEventListener('close', onClose);
      if (dlg.open) dlg.close();
      resolve(idx);
    };
    const onClose = () => finish(null);
    dlg.addEventListener('close', onClose);

    const card = (it, isNew) => `${poster(it)}${isNew ? '<span class="new">New</span>' : `<span class="muted">#${state.items.indexOf(it) + 1} · ${TYPE_LABEL[it.type]}</span>`}
      <span class="t">${esc(it.title)}</span>${it.rating !== null && it.rating !== undefined ? `<span class="muted">${fmtScore(it.rating)}/10</span>` : ''}`;

    const step = () => {
      if (lo >= hi) return finish(lo);
      const mid = Math.floor((lo + hi) / 2);
      const other = others[mid];
      asked++;
      $('duelProgress').textContent = `Question ${asked} of about ${total}`;
      $('duelA').innerHTML = card(item, true);
      $('duelB').innerHTML = card(other, false);
      $('duelA').onclick = () => { hi = mid; step(); };      // new one is better → goes above
      $('duelB').onclick = () => { lo = mid + 1; step(); };  // existing is better → goes below
    };
    $('duelTop').onclick = () => finish(0);
    $('duelBottom').onclick = () => finish(others.length);
    step();
    if (!dlg.open) dlg.showModal();
  });
}

// ---------- sync between devices (a file in the user's own private GitHub repository) ----------
// Each device keeps its own copy and merges with the shared file:
//  • an item's newest edit wins (updatedAt);
//  • a removal wins over edits made before it (deleted tombstones);
//  • the ranking order comes from whichever device re-ordered last, and titles
//    that only the other device has are slotted in next to their old neighbours.
const SYNC_KEY = 'myRankings.sync';
const SYNC_FILE = 'rankings.json';
const DEFAULT_SYNC_REPO = 'peskert101-cloud/my-rankings-data';
const GH_API = window.RANKINGS_GH_API || 'https://api.github.com'; // overridable only for testing
let syncCfg = null;
try { syncCfg = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null'); } catch { syncCfg = null; }
let syncTimer = null;
let syncRunning = false;
let syncAgain = false;

const later = (a, b) => ((a || '') > (b || '') ? a : b) || '';
// newer edit wins; on an exact tie the larger id wins, so every device picks the same one
const newer = (x, y) => ((x.updatedAt || '') !== (y.updatedAt || '') ? (x.updatedAt || '') > (y.updatedAt || '') : x.id > y.id);

function mergeLists(a, b) {
  const deleted = { ...a.deleted };
  for (const [id, t] of Object.entries(b.deleted || {})) deleted[id] = later(deleted[id], t);

  const byId = new Map();
  for (const it of [...a.items, ...b.items]) {
    const cur = byId.get(it.id);
    if (!cur || newer(it, cur)) byId.set(it.id, it);
  }
  for (const [id, it] of byId) if (deleted[id] && deleted[id] >= (it.updatedAt || '')) byId.delete(id);

  // the same title added separately on two devices → keep one copy
  const byKey = new Map();
  const remap = {};
  for (const it of [...byId.values()]) {
    if (!it.key) continue;
    const other = byKey.get(it.key);
    if (!other) { byKey.set(it.key, it); continue; }
    const [keep, drop] = newer(it, other) ? [it, other] : [other, it];
    byKey.set(it.key, keep);
    byId.delete(drop.id);
    remap[drop.id] = keep.id;
    deleted[drop.id] = later(nowIso(), drop.updatedAt);
  }

  const aNewer = (a.orderUpdatedAt || '') >= (b.orderUpdatedAt || '');
  const [primary, secondary] = aNewer ? [a, b] : [b, a];
  const ids = (list) => list.items.map((i) => remap[i.id] || i.id);
  const order = [];
  for (const id of ids(primary)) if (byId.has(id) && !order.includes(id)) order.push(id);
  const sec = ids(secondary);
  sec.forEach((id, idx) => {
    if (!byId.has(id) || order.includes(id)) return;
    let pos = 0;
    for (let j = idx - 1; j >= 0; j--) {
      const k = order.indexOf(sec[j]);
      if (k >= 0) { pos = k + 1; break; }
    }
    order.splice(pos, 0, id);
  });

  return {
    items: order.map((id) => {
      const it = byId.get(id);
      return remap[it.partOfId] ? { ...it, partOfId: remap[it.partOfId] } : it;
    }),
    deleted: cleanDeleted(deleted),
    orderUpdatedAt: later(a.orderUpdatedAt, b.orderUpdatedAt),
  };
}

function sameData(x, y) {
  const canon = (d) => JSON.stringify([
    d.orderUpdatedAt || '',
    Object.keys(d.deleted || {}).sort().map((k) => [k, d.deleted[k]]),
    d.items,
  ]);
  return canon(x) === canon(y);
}

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function ghFetch(url, token, init = {}) {
  return fetch(url, {
    ...init,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers || {}),
    },
  });
}
const fileUrl = () => `${GH_API}/repos/${syncCfg.repo}/contents/${SYNC_FILE}`;

async function syncFailure(res) {
  let detail = '';
  try { detail = (await res.json()).message || ''; } catch { /* ignore */ }
  if (res.status === 401) return new Error('GitHub no longer accepts the token (it may have expired). Open Sync and paste a new one.');
  if (res.status === 403) return new Error('The token isn\'t allowed to change the repository. It needs "Contents: Read and write".');
  if (res.status === 404) return new Error('Can\'t find the sync repository. Open Sync and check its name and the token\'s access.');
  return new Error(`GitHub answered ${res.status}${detail ? `: ${detail}` : ''}`);
}

async function pullRemote() {
  const res = await ghFetch(fileUrl(), syncCfg.token);
  if (res.status === 404) {
    // file not there yet is fine; repository not there (or no access) is not
    const repo = await ghFetch(`${GH_API}/repos/${syncCfg.repo}`, syncCfg.token);
    if (repo.ok) return { sha: null, data: null };
    throw await syncFailure(repo);
  }
  if (!res.ok) throw await syncFailure(res);
  const meta = await res.json();
  let text;
  if (meta.content) text = b64decode(meta.content);
  else { // files over 1 MB come without inline content
    const raw = await ghFetch(fileUrl(), syncCfg.token, { headers: { Accept: 'application/vnd.github.raw' } });
    if (!raw.ok) throw await syncFailure(raw);
    text = await raw.text();
  }
  const parsed = JSON.parse(text);
  return {
    sha: meta.sha,
    data: {
      items: (parsed.items || []).map(cleanItem).filter(Boolean),
      deleted: cleanDeleted(parsed.deleted),
      orderUpdatedAt: typeof parsed.orderUpdatedAt === 'string' ? parsed.orderUpdatedAt : '',
    },
  };
}

const dialogOpen = () => !!document.querySelector('dialog[open]');

function setSyncStatus(kind, text) {
  const el = $('syncStatus');
  el.dataset.kind = kind;
  el.textContent = text;
}

function showSyncedStatus() {
  if (!syncCfg) return setSyncStatus('off', 'Sync is off');
  if (!syncCfg.lastSync) return setSyncStatus('idle', 'Sync is on');
  const mins = Math.round((Date.now() - new Date(syncCfg.lastSync)) / 60000);
  setSyncStatus('ok', mins < 1 ? 'Synced just now' : mins < 60 ? `Synced ${mins} min ago` : `Synced ${new Date(syncCfg.lastSync).toLocaleString()}`);
}

function scheduleSync(delay = 1500) {
  if (!syncCfg) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}

async function syncNow() {
  if (!syncCfg) return showSyncedStatus();
  if (syncRunning) { syncAgain = true; return; }
  // don't swap the list out from under an open editor; try again once it's closed
  if (dialogOpen()) return scheduleSync(3000);
  if (!navigator.onLine) return setSyncStatus('wait', 'Offline — will sync when back online');
  syncRunning = true;
  setSyncStatus('busy', 'Syncing…');
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { sha, data } = await pullRemote();
      if (dialogOpen()) { syncAgain = true; break; }
      const merged = data ? mergeLists(dataPayload(), data) : dataPayload();
      if (!sameData(merged, dataPayload())) {
        setData(merged);
        render();
        persistLocal();
      }
      if (data && sameData(merged, data)) break; // shared copy already up to date
      const body = JSON.stringify({ app: 'my-rankings', version: 2, savedAt: nowIso(), savedBy: STANDALONE ? 'phone' : 'PC', ...dataPayload() }, null, 1);
      const put = await ghFetch(fileUrl(), syncCfg.token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: `Sync from ${STANDALONE ? 'phone' : 'PC'}`, content: b64encode(body), ...(sha ? { sha } : {}) }),
      });
      if (put.ok) break;
      if (put.status === 409 || put.status === 422) continue; // another device saved first — merge again
      throw await syncFailure(put);
    }
    syncCfg.lastSync = nowIso();
    localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
    showSyncedStatus();
  } catch (e) {
    console.error(e);
    setSyncStatus('error', e instanceof TypeError ? 'Couldn\'t reach GitHub — will try again' : e.message);
  } finally {
    syncRunning = false;
    if (syncAgain) { syncAgain = false; scheduleSync(2000); }
  }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
window.addEventListener('online', () => syncNow());
setInterval(() => { if (!document.hidden) syncNow(); }, 2 * 60 * 1000);
setInterval(() => { if (syncCfg && !syncRunning && $('syncStatus').dataset.kind === 'ok') showSyncedStatus(); }, 30 * 1000);

// Catch pasted text that can't be a GitHub token before sending it (fetch rejects
// non-Latin-1 characters with a TypeError that would otherwise look like "offline").
function tokenProblem(token) {
  if (/[^\x21-\x7e]/.test(token)) {
    return 'That has characters a GitHub token never contains. Copy the token again from GitHub (it starts with github_pat_).';
  }
  if (!/^(github_pat_|ghp_)/.test(token)) {
    return `That doesn't look like a GitHub token — it should start with github_pat_ and be about 90 characters long (this is ${token.length}). ` +
      'You may have copied the token\'s name instead of the token itself.';
  }
  if (token.startsWith('github_pat_') && token.length < 80) {
    return `That token looks cut short (${token.length} characters; a full one is about 93). Copy the whole thing again.`;
  }
  return '';
}

$('syncShowToken').addEventListener('click', () => {
  const f = $('syncToken');
  f.type = f.type === 'password' ? 'text' : 'password';
  $('syncShowToken').textContent = f.type === 'password' ? 'Show' : 'Hide';
});

// settings dialog
$('syncBtn').addEventListener('click', () => {
  $('syncToken').type = 'password';
  $('syncShowToken').textContent = 'Show';
  $('syncRepo').value = syncCfg?.repo || DEFAULT_SYNC_REPO;
  $('syncToken').value = '';
  $('syncToken').placeholder = syncCfg ? 'Saved — leave empty to keep it' : 'github_pat_…';
  $('syncToken').required = !syncCfg;
  $('syncOff').hidden = !syncCfg;
  $('syncMsg').textContent = '';
  $('syncDlg').showModal();
});
$('syncCancel').addEventListener('click', () => $('syncDlg').close());
$('syncOff').addEventListener('click', () => {
  syncCfg = null;
  localStorage.removeItem(SYNC_KEY);
  $('syncDlg').close();
  showSyncedStatus();
  toast('Sync turned off on this device');
});
$('syncForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const repo = $('syncRepo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const typed = $('syncToken').value.replace(/\s+/g, ''); // copied tokens often pick up spaces or line breaks
  const token = typed || syncCfg?.token || '';
  const msg = $('syncMsg');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { msg.textContent = 'Repository should look like yourname/my-rankings-data.'; return; }
  if (!token) { msg.textContent = 'Paste your access token.'; return; }
  const problem = tokenProblem(token);
  if (problem) { msg.textContent = problem; return; }
  msg.textContent = 'Checking with GitHub…';
  try {
    const res = await ghFetch(`${GH_API}/repos/${repo}`, token);
    if (res.status === 401) throw new Error('GitHub didn\'t accept that token. Make sure you copied all of it.');
    if (res.status === 404) throw new Error('Can\'t see that repository with this token. Check the name, and that the token was given access to it.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const info = await res.json();
    if (!info.private) throw new Error('That repository is public, so anyone could read your list. Make it private on GitHub first.');
  } catch (err) {
    msg.textContent = err instanceof TypeError ? 'Couldn\'t reach GitHub. Check your internet connection.' : err.message;
    return;
  }
  syncCfg = { repo, token, lastSync: '' };
  localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
  $('syncDlg').close();
  toast('Sync is on');
  syncNow();
});

// ---------- export / import ----------
$('exportBtn').addEventListener('click', async () => {
  const json = JSON.stringify({ app: 'my-rankings', version: 1, exportedAt: new Date().toISOString(), items: state.items }, null, 2);
  const name = `my-rankings-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([json], name, { type: 'application/json' });
  // phones: open the share sheet (save to Files, AirDrop, email…); computers: download
  if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ files: [file], title: 'My Rankings backup' }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Exported ${state.items.length} titles`);
});

let pendingImport = [];
$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    pendingImport = (Array.isArray(parsed) ? parsed : parsed.items || []).map(cleanItem).filter(Boolean);
  } catch {
    pendingImport = [];
  }
  if (!pendingImport.length) return toast('That file has no rankings in it');
  const have = new Set(state.items.flatMap((i) => [i.id, i.key].filter(Boolean)));
  const fresh = pendingImport.filter((i) => !have.has(i.id) && !(i.key && have.has(i.key))).length;
  $('importInfo').textContent =
    `The file has ${pendingImport.length} titles. ${fresh} of them aren't in your list yet. ` +
    `"Add" puts the new ones at the bottom of your ranking; "Replace" swaps your list for the file's.`;
  $('importMerge').disabled = !fresh;
  $('importDlg').showModal();
});
$('importCancel').addEventListener('click', () => $('importDlg').close());
$('importMerge').addEventListener('click', () => {
  const have = new Set(state.items.flatMap((i) => [i.id, i.key].filter(Boolean)));
  const fresh = pendingImport.filter((i) => !have.has(i.id) && !(i.key && have.has(i.key)));
  state.items.push(...fresh);
  fresh.forEach((i) => delete state.deleted[i.id]);
  touchOrder();
  $('importDlg').close();
  render();
  save();
  toast(`Added ${fresh.length} titles`);
});
$('importReplace').addEventListener('click', () => {
  if (!confirm(`Replace your ${state.items.length} titles with the ${pendingImport.length} from the file?`)) return;
  const keep = new Set(pendingImport.map((i) => i.id));
  const t = nowIso();
  state.items.forEach((i) => { if (!keep.has(i.id)) state.deleted[i.id] = t; });
  pendingImport.forEach((i) => delete state.deleted[i.id]);
  state.items = pendingImport;
  touchOrder();
  $('importDlg').close();
  render();
  save();
  toast(`Imported ${pendingImport.length} titles`);
});

load();
