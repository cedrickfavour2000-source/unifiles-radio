// UniFiles Radio: Apple-Music-style song radio (YouTube Music) + live internet radio (Radio Browser).
// UniFiles media plugin API v3. HTTP, URL validation, downloads and playback stay native.
// Song radio parsing/playback is adapted from monokaijs/unifiles-youtube-music (MIT).

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const isVideoId = id => /^[A-Za-z0-9_-]{11}$/.test(id);
const isUuid = id => /^[0-9a-f-]{36}$/i.test(id);
const YTM_CLIENT = { clientName: "WEB_REMIX", clientVersion: "1.20261028.01.00", hl: "en", gl: "NG" };
const RB_HOSTS = ["de1.api.radio-browser.info", "fi1.api.radio-browser.info", "at1.api.radio-browser.info", "de2.api.radio-browser.info"];
const PAGE = 60;

// Must mirror playbackHosts in plugin.json. Stations on other hosts are hidden so nothing fails to play.
export const STREAM_HOSTS = [
  "*.zeno.fm", "*.surfernetwork.com", "*.radiohost.de", "*.zenolive.com", "*.zenomedia.com", "*.streamguys1.com", "*.streamtheworld.com",
  "*.mixlr.com", "*.radio.co", "*.radioking.com", "*.somafm.com", "*.181fm.com", "*.akamaized.net",
  "*.bbcmedia.co.uk", "*.infomaniak.ch", "*.radiojar.com", "*.laut.fm", "*.radioca.st", "*.sharp-stream.com",
  "*.asurahosting.com", "*.fastcast4u.com", "*.webgateready.com", "*.imediaport.com", "*.rcast.net",
  "*.musicradio.com", "*.torontocast.com", "*.securenetsystems.net", "*.cdnstream1.com", "*.radiostreamlive.com",
  "*.rautemusik.fm", "*.mdstrm.com", "*.streamingmedia.it", "*.dlf.de", "*.ilovemusic.de", "*.listen2myradio.com",
  "*.shoutcastmedia.net", "*.revma.ihrhls.com", "*.ihrhls.com", "*.audioboom.com", "*.radionetz.de", "*.reyfm.de",
];
export const ART_HOSTS = ["*.ytimg.com", "yt3.ggpht.com", "lh3.googleusercontent.com", "yt3.googleusercontent.com"];

function hostAllowed(url, patterns) {
  // QuickJS has no URL global, so parse the host by hand.
  const m = /^https?:\/\/(?:[^@/?#]*@)?([^/:?#]+)/i.exec(url ?? "");
  if (!m) return false;
  const h = m[1].toLowerCase();
  return patterns.some(p => p.startsWith("*.") ? h.endsWith(p.slice(1)) : h === p);
}
// iOS refuses plain HTTP; every allowlisted host serves the same path over HTTPS.
function streamUrl(raw) {
  if (typeof raw !== "string") return null;
  const url = raw.trim().replace(/^http:\/\//i, "https://").replace(/^(https:\/\/[^/:]+):80(\/|$)/i, "$1$2");
  return url.startsWith("https://") && hostAllowed(url, STREAM_HOSTS) ? url : null;
}

// ---------- YouTube Music (song radio) ----------
function text(v) { const r = v?.simpleText ?? v?.runs?.map(x => x.text ?? "").join(""); return r || null; }
function field(v, key) {
  if (!v || typeof v !== "object") return null;
  if (Object.hasOwn(v, key)) return v[key];
  for (const c of Object.values(v)) { const f = field(c, key); if (f != null) return f; }
  return null;
}
function thumb(v) { const u = field(v, "thumbnails")?.at(-1)?.url; return typeof u === "string" && u.startsWith("https://") ? u : null; }
function clock(s) {
  if (typeof s !== "string" || !/^\d+(?::\d+)+$/.test(s)) return null;
  return s.split(":").reduce((t, p) => t * 60 + Number(p), 0) * 1000;
}
const ytm = (endpoint, body) => host.http.json({
  url: `https://music.youtube.com/youtubei/v1/${endpoint}`, method: "POST",
  headers: { "Content-Type": "application/json", "Origin": "https://music.youtube.com" },
  body: JSON.stringify({ ...body, context: { client: YTM_CLIENT } }),
});
function ytTrack(row, source) {
  if (row.playlistPanelVideoRenderer) {
    const r = row.playlistPanelVideoRenderer;
    const id = r.videoId ?? r.navigationEndpoint?.watchEndpoint?.videoId;
    if (!isVideoId(id ?? "")) return null;
    const by = text(r.longBylineText ?? r.shortBylineText);
    const artist = by?.split("•")[0].trim() || null;
    return { id, reference: { sourceInstanceId: source, itemId: id }, title: text(r.title) ?? "Unknown", kind: "track",
      subtitle: artist, artist, album: null, artwork: thumb(r), artworkAspect: "square",
      durationMs: clock(text(r.lengthText)), playable: true, resumePositionMs: 0 };
  }
  const r = row.musicResponsiveListItemRenderer;
  if (!r) return null;
  const first = r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const id = r.playlistItemData?.videoId ?? first?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId;
  if (!isVideoId(id ?? "")) return null;
  const line = text(r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text) ?? "";
  const parts = line.split("•").map(s => s.trim()).filter(p => p && !/^(Song|Video)$/.test(p) && !/ (views|plays)$/.test(p));
  const artist = parts[0]?.replace(/ - Topic$/, "") ?? null;
  return { id, reference: { sourceInstanceId: source, itemId: id }, title: text(first) ?? "Unknown", kind: "track",
    subtitle: artist, artist, album: null, artwork: thumb(r), artworkAspect: "square",
    durationMs: clock(parts.find(p => /^\d+(?::\d+)+$/.test(p))), playable: true, resumePositionMs: 0 };
}
function collectYt(v, source, out) {
  if (!v || typeof v !== "object" || out.length >= 200) return;
  if (v.playlistPanelVideoRenderer || v.musicResponsiveListItemRenderer) {
    const t = ytTrack(v, source);
    if (t && !out.some(o => o.reference.itemId === t.reference.itemId)) out.push(t);
    return;
  }
  for (const c of Object.values(v)) collectYt(c, source, out);
}
export function parseRadio({ data, sourceInstanceId, parent, offset = 0 }) {
  if (data?.error) fail("connection_failed", `YouTube error ${data.error.code}`);
  const items = [];
  collectYt(data, sourceInstanceId, items);
  items.forEach((it, i) => { it.id = `${it.reference.itemId}:${offset + i}`; });
  const token = field(data, "nextRadioContinuationData")?.continuation ?? field(data, "nextContinuationData")?.continuation;
  return { items, sections: [], nextCursor: token && items.length ? JSON.stringify({ parent, token, offset: offset + items.length }) : null };
}
async function songRadio(source, vid, cursor) {
  if (!isVideoId(vid)) fail("invalid_path", "YouTube video ID");
  const parent = `radio:${vid}`;
  if (cursor) {
    const c = parseCursor(cursor, parent);
    return parseRadio({ data: await ytm("next", { continuation: c.token }), sourceInstanceId: source, parent, offset: c.offset });
  }
  return parseRadio({ data: await ytm("next", { videoId: vid, playlistId: `RDAMVM${vid}` }), sourceInstanceId: source, parent });
}
async function searchSongs(source, query) {
  // "EgWKAQIIAWoKEAkQBRAKEAMQBA==" filters YouTube Music search to songs only.
  const data = await ytm("search", { query, params: "EgWKAQIIAWoKEAkQBRAKEAMQBA==" });
  const tracks = [];
  collectYt(data, source, tracks);
  return tracks.slice(0, 15).map(t => ({ ...t, id: `radio:${t.reference.itemId}`, kind: "collection", playable: false,
    reference: { sourceInstanceId: source, itemId: `radio:${t.reference.itemId}` },
    title: `${t.title} Radio`, subtitle: t.artist ? `Station · based on ${t.artist}` : "Station", durationMs: null }));
}
async function resolveTrack(vid) {
  const data = await host.http.json({ url: "https://www.youtube.com/youtubei/v1/player", method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "com.google.android.youtube/21.02.35 (Linux; U; Android 11) gzip" },
    body: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "21.02.35", androidSdkVersion: 30, osName: "Android", osVersion: "11", hl: "en", gl: "NG" } }, videoId: vid, contentCheckOk: true, racyCheckOk: true }) });
  return parsePlayback({ data });
}
export function parsePlayback({ data }) {
  const status = data?.playabilityStatus?.status;
  if (status === "LOGIN_REQUIRED") fail("authentication_failed", "YouTube requires sign-in for this item");
  if (status !== "OK") fail("unsupported", "This song is unavailable for playback");
  const audio = (data.streamingData?.adaptiveFormats ?? []).filter(f => f.mimeType?.startsWith("audio/mp4") && typeof f.url === "string" && f.audioTrack?.audioIsDefault !== false)
    .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  const f = audio[0];
  if (!f) fail("unsupported", "YouTube did not provide a direct audio stream");
  const secs = data.videoDetails?.lengthSeconds;
  const exp = Number(/[?&]expire=(\d+)/.exec(f.url)?.[1]);
  return { url: f.url, mimeType: "audio/mp4", durationMs: /^\d+$/.test(secs ?? "") ? Number(secs) * 1000 : null,
    canDownload: true, expiresAt: Number.isSafeInteger(exp) && exp > 0 ? exp * 1000 : null };
}

// ---------- Radio Browser (live stations) ----------
async function rb(path) {
  let last;
  for (const h of RB_HOSTS) {
    try {
      const data = await host.http.json({ url: `https://${h}/json/${path}`, method: "GET", headers: { "User-Agent": "UniFilesRadio/1.0" } });
      if (data && typeof data === "object") return data;
    } catch (e) { last = e; }
  }
  fail("connection_failed", `Radio directory unreachable${last?.message ? `: ${last.message}` : ""}`);
}
export function stationItem(s, source) {
  if (!s || !isUuid(s.stationuuid ?? "") || !streamUrl(s.url_resolved || s.url)) return null;
  const fav = typeof s.favicon === "string" && s.favicon.startsWith("https://") && hostAllowed(s.favicon, ART_HOSTS) ? s.favicon : null;
  const where = [s.state, s.country].filter(Boolean).join(", ");
  const tags = (s.tags ?? "").split(",").map(t => t.trim()).filter(t => t && t.length < 30 && !/[/:]/.test(t)).slice(0, 2).join(", ");
  const name = (s.name ?? "").trim() || "Radio station";
  return { id: `st:${s.stationuuid}`, reference: { sourceInstanceId: source, itemId: `st:${s.stationuuid}` },
    title: name, kind: "track", subtitle: ["Live", where || null, tags || null].filter(Boolean).join(" · "),
    artist: name, album: null, artwork: fav, artworkAspect: "square", durationMs: null, playable: true, resumePositionMs: 0 };
}
export function stationPage(list, source, parent, offset, rawCount) {
  const seen = new Set(); const items = [];
  for (const s of Array.isArray(list) ? list : []) {
    const it = stationItem(s, source);
    const key = it && `${it.title.toLowerCase()}|${streamUrl(s.url_resolved || s.url)}`;
    if (!it || seen.has(key) || seen.has(it.id)) continue;
    seen.add(key); seen.add(it.id); items.push(it);
  }
  return { items, sections: [], nextCursor: rawCount >= PAGE ? JSON.stringify({ parent, offset: offset + rawCount }) : null };
}
const q = o => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
const base = { hidebroken: "true", order: "votes", reverse: "true", limit: PAGE };
async function stations(source, parent, offset) {
  let path;
  if (parent === "top") path = `stations/search?${q({ ...base, offset })}`;
  else if (parent.startsWith("country:")) {
    const cc = parent.slice(8); if (!/^[A-Z]{2}$/.test(cc)) fail("invalid_path", "Country code");
    path = `stations/search?${q({ ...base, countrycode: cc, offset })}`;
  } else if (parent.startsWith("tag:")) {
    const tag = parent.slice(4); if (!tag || tag.length > 60) fail("invalid_path", "Genre");
    path = `stations/search?${q({ ...base, tag, tagExact: "false", offset })}`;
  } else if (parent.startsWith("find:")) {
    const name = parent.slice(5); if (!name || name.length > 200) fail("invalid_path", "Search");
    path = `stations/search?${q({ ...base, name, offset })}`;
  } else fail("invalid_path", "Unknown radio folder");
  const list = await rb(path);
  return stationPage(list, source, parent, offset, Array.isArray(list) ? list.length : 0);
}

// ---------- Browse tree ----------
const GENRES = [["afrobeats", "Afrobeats"], ["gospel", "Gospel"], ["hip hop", "Hip-Hop"], ["r&b", "R&B"], ["pop", "Pop"],
  ["highlife", "Highlife"], ["amapiano", "Amapiano"], ["jazz", "Jazz"], ["chill", "Chill"], ["news", "News & Talk"], ["sports", "Sports"]];
const COUNTRIES = [["NG", "Nigeria"], ["GH", "Ghana"], ["ZA", "South Africa"], ["KE", "Kenya"], ["GB", "United Kingdom"], ["US", "United States"]];
const SEEDS = [["Burna Boy Last Last", "Afrobeats"], ["Asake Lonely At The Top", "Street-pop"], ["Rema Calm Down", "Afropop"],
  ["Moses Bliss Too Faithful", "Gospel"], ["Tems Free Mind", "Alté & R&B"], ["Davido Unavailable", "Afrobeats"]];
const folder = (source, id, title, subtitle = null) => ({ id, reference: { sourceInstanceId: source, itemId: id }, title, kind: "collection",
  subtitle, artwork: null, durationMs: null, playable: false, resumePositionMs: 0 });

function parseCursor(cursor, parent) {
  if (cursor.length > 32768) fail("invalid_path", "Cursor too large");
  let c; try { c = JSON.parse(cursor); } catch { fail("invalid_path", "Invalid cursor"); }
  if (!c || c.parent !== parent || !Number.isSafeInteger(c.offset ?? 0) || c.offset < 0 || c.offset > 100000) fail("invalid_path", "Cursor belongs to another folder");
  return c;
}

async function home(source) {
  const items = []; const sections = [];
  const add = (title, list) => { if (list.length) { items.push(...list); sections.push({ title, itemIds: list.map(i => i.id) }); } };
  // Song radio seeds resolve to a real top song, so each station has a true starting track.
  const [ngPage, ...found] = await Promise.all([
    stations(source, "country:NG", 0).catch(() => null),
    ...SEEDS.map(([query]) => searchSongs(source, query).then(r => r[0] ?? null).catch(() => null)),
  ]);
  const ng = ngPage ? ngPage.items.slice(0, 20) : [];
  const seeds = found.map((s, i) => s && { ...s, subtitle: `Station · ${SEEDS[i][1]}` }).filter(Boolean);
  add("Song radio", seeds);
  add("Live in Nigeria", ng);
  add("Genres", GENRES.map(([t, n]) => folder(source, `tag:${t}`, n, "Live stations")));
  add("Countries", [folder(source, "top", "Top worldwide", "Most loved stations"), ...COUNTRIES.map(([c, n]) => folder(source, `country:${c}`, n, "Live stations"))]);
  return { items, sections, nextCursor: null };
}

export async function browse({ sourceInstanceId: source, parent = null, query = null, cursor = null }) {
  if (!query?.trim()) query = null;
  if (query !== null) {
    if (query.length > 200) fail("invalid_path", "Search too long");
    const items = []; const sections = [];
    try { const songs = await searchSongs(source, query); if (songs.length) { items.push(...songs); sections.push({ title: "Start a song radio", itemIds: songs.map(s => s.id) }); } } catch { /* stations may still match */ }
    try { const live = (await stations(source, `find:${query}`, 0)).items.slice(0, 30); if (live.length) { items.push(...live); sections.push({ title: "Live stations", itemIds: live.map(s => s.id) }); } } catch { /* ignore */ }
    if (!items.length) fail("connection_failed", "Nothing found, or the network is unreachable");
    return { items, sections, nextCursor: null };
  }
  if (parent === null) return home(source);
  if (parent.startsWith("radio:")) return songRadio(source, parent.slice(6), cursor);
  const offset = cursor ? parseCursor(cursor, parent).offset : 0;
  return stations(source, parent, offset);
}

export async function resolve({ itemId, options = {} }) {
  if (options.mode && options.mode !== "audio") fail("unsupported", "Radio is audio only");
  if (itemId.startsWith("st:")) {
    const id = itemId.slice(3); if (!isUuid(id)) fail("invalid_path", "Station ID");
    const list = await rb(`stations/byuuid/${id}`);
    const s = Array.isArray(list) ? list[0] : null;
    const url = streamUrl(s?.url_resolved || s?.url);
    if (!url) fail("unsupported", "This station's stream isn't available");
    rb(`url/${id}`).catch(() => {}); // counts a listen in the open directory, as its rules ask
    const codec = (s.codec ?? "").toUpperCase();
    const mimeType = s.hls || /\.m3u8(\?|$)/i.test(url) ? "application/vnd.apple.mpegurl" : codec.includes("AAC") ? "audio/aac" : codec.includes("OGG") ? "audio/ogg" : "audio/mpeg";
    return { url, mimeType, durationMs: null, canDownload: false, expiresAt: null };
  }
  if (!isVideoId(itemId)) fail("invalid_path", "Unknown item");
  return resolveTrack(itemId);
}

// Up next: a song keeps its radio going; a station suggests similar live stations.
export async function related({ sourceInstanceId, itemId, cursor = null }) {
  if (isVideoId(itemId)) return songRadio(sourceInstanceId, itemId, cursor);
  if (itemId.startsWith("st:") && isUuid(itemId.slice(3))) {
    const s = (await rb(`stations/byuuid/${itemId.slice(3)}`))?.[0];
    const tag = (s?.tags ?? "").split(",")[0]?.trim();
    const parent = tag ? `tag:${tag}` : s?.countrycode ? `country:${s.countrycode}` : "top";
    const page = await stations(sourceInstanceId, parent, cursor ? parseCursor(cursor, parent).offset : 0);
    page.items = page.items.filter(i => i.reference.itemId !== itemId);
    return page;
  }
  return { items: [], sections: [], nextCursor: null };
}
