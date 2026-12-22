// UniFiles Radio: Apple-Music-style song radio (YouTube Music) + live internet radio (Radio Browser).
// UniFiles provider API v2 (same as the released YouTube Music plugin v3.0.0). HTTP, URL validation, downloads and playback stay native.
// Song radio parsing/playback is adapted from monokaijs/unifiles-youtube-music (MIT).

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const isVideoId = id => /^[A-Za-z0-9_-]{11}$/.test(id);
const isUuid = id => /^[0-9a-f-]{36}$/i.test(id);
const YTM_CLIENT = { clientName: "WEB_REMIX", clientVersion: "1.20261028.01.00", hl: "en", gl: "NG" };
const RB_HOSTS = ["de1.api.radio-browser.info", "fi1.api.radio-browser.info", "at1.api.radio-browser.info", "de2.api.radio-browser.info"];
const PAGE = 60;

// Must mirror playbackHosts in plugin.json. Stations on other hosts are hidden so nothing fails to play.
const STREAM_HOSTS = [
  "*.ihrhls.com", "*.streamtheworld.com", "*.181fm.com", "*.powerhitz.com", "*.somafm.com", "*.streamguys1.com", "*.kcrw.com", "*.ntslive.net", "*.radiomast.io", "*.radioparadise.com", "*.amperwave.net", "*.classichits109.com", "*.fastcast4u.com",
];
const ART_HOSTS = ["*.ytimg.com", "yt3.ggpht.com", "lh3.googleusercontent.com", "yt3.googleusercontent.com"];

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
      subtitle: artist, artwork: thumb(r),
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
    subtitle: artist, artwork: thumb(r),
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
    title: `${t.title} Radio`, subtitle: t.subtitle ? `Station · based on ${t.subtitle}` : "Station", durationMs: null }));
}
// Patched by cedrickfavour2000-source (radio 1.0.4, 2026-12-22, ported from Jinn 4.0.6): try several InnerTube clients
// with visitorData, keep going on any non-OK status, and report every client's answer.
const PLAYER_CLIENTS = [
  { label: "VIS", directOk: true, ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", id: 101,
    client: { clientName: "VISIONOS", clientVersion: "1.02", deviceMake: "Apple", deviceModel: "RealityDevice17,1", osName: "visionOS", osVersion: "26.5.23O471" } },
  { label: "VR", ua: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip", id: 28,
    client: { clientName: "ANDROID_VR", clientVersion: "1.65.10", deviceMake: "Oculus", deviceModel: "Quest 3", androidSdkVersion: 32, osName: "Android", osVersion: "12L" } },
  { label: "IOS", ua: "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)", id: 5,
    client: { clientName: "IOS", clientVersion: "21.26.4", deviceMake: "Apple", deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.3.2.22D82" } },
  { label: "AND", ua: "com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip", id: 3,
    client: { clientName: "ANDROID", clientVersion: "21.26.364", androidSdkVersion: 30, osName: "Android", osVersion: "11" } },
  { label: "TV", ua: "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version", id: 75,
    client: { clientName: "TVHTML5_SIMPLY", clientVersion: "1.0" } },
  { label: "MWEB", ua: "Mozilla/5.0 (iPad; CPU OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1,gzip(gfe)", id: 2,
    client: { clientName: "MWEB", clientVersion: "2.20260708.05.00" } },
];
let cachedVisitor = null;
async function visitorData() {
  if (cachedVisitor !== null) return cachedVisitor || null;
  cachedVisitor = ""; // best effort, fetched at most once, never throws
  try {
    const request = host.http.json({ url: "https://www.youtube.com/youtubei/v1/visitor_id", method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: "2.20260708.00.00", hl: "en", gl: "US" } } }) });
    const data = typeof setTimeout === "function"
      ? await Promise.race([request, new Promise(done => setTimeout(() => done(null), 3000))])
      : await request;
    const v = data?.responseContext?.visitorData;
    if (typeof v === "string" && v.length < 512) cachedVisitor = v;
  } catch (_) {}
  return cachedVisitor;
}
async function fetchPlayer(itemId, entry, visitor) {
  const headers = { "Content-Type": "application/json", "User-Agent": entry.ua };
  const client = { ...entry.client, hl: "en", gl: "US" };
  if (visitor) client.visitorData = visitor;
  return host.http.json({ url: "https://www.youtube.com/youtubei/v1/player", method: "POST", headers,
    body: JSON.stringify({ context: { client }, videoId: itemId, contentCheckOk: true, racyCheckOk: true,
      playbackContext: { contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" } } }) });
}
function hlsFallback(data) {
  const url = data?.streamingData?.hlsManifestUrl;
  if (data?.playabilityStatus?.status !== "OK" || typeof url !== "string") return null;
  const seconds = data.videoDetails?.lengthSeconds;
  const ms = typeof seconds === "string" && /^\d+$/.test(seconds) ? Number(seconds) * 1000 : null;
  return { url, mimeType: "application/x-mpegURL", durationMs: Number.isSafeInteger(ms) ? ms : null, canDownload: false, expiresAt: null };
}
function shortReason(data, error) {
  if (error && !data) return "NET";
  const st = data?.playabilityStatus?.status ?? "NONE";
  const r = String(data?.playabilityStatus?.reason ?? "");
  if (/bot/i.test(r)) return "BOT";
  return { OK: "NOLINK", LOGIN_REQUIRED: "LOGIN", UNPLAYABLE: "UNPLAY", ERROR: "ERR", AGE_CHECK_REQUIRED: "AGE" }[st] ?? st.slice(0, 8);
}
async function counterparts(itemId) {
  // YouTube Music pairs songs (ATV) with music videos (OMV); try the other one if blocked.
  try {
    const data = await host.http.json({ url: "https://music.youtube.com/youtubei/v1/next", method: "POST",
      headers: { "Content-Type": "application/json", "Origin": "https://music.youtube.com" },
      body: JSON.stringify({ videoId: itemId, context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20261028.01.00", hl: "en", gl: "US" } } }) });
    const found = new Set(); const walk = (o, inCp) => {
      if (!o || typeof o !== "object" || found.size > 3) return;
      if (inCp && typeof o.videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(o.videoId) && o.videoId !== itemId) found.add(o.videoId);
      for (const [k, v] of Object.entries(o)) walk(v, inCp || k === "counterpart");
    };
    walk(data, false);
    return [...found].slice(0, 2);
  } catch (_) { return []; }
}
// googlevideo refuses direct URLs from ANDROID_VR/IOS/ANDROID/MWEB without a PO token
// (and the plugin API cannot pass the client's User-Agent to the player). So: VISIONOS direct
// URLs (no PO token per yt-dlp), then any HLS manifest, then other direct URLs as a last resort.
async function tryAll(itemId, parse, notes) {
  let visitor = null; try { visitor = await visitorData(); } catch (_) {}
  let hls = null, lastResort = null;
  for (const entry of PLAYER_CLIENTS) {
    let data = null;
    try { data = await fetchPlayer(itemId, entry, visitor); } catch (error) { notes.push(`${entry.label}:${shortReason(null, error)}`); continue; }
    let direct = null;
    try { direct = parse(data); } catch (_) {}
    if (direct && entry.directOk) return { result: direct };
    const h = hlsFallback(data);
    if (h && !hls) hls = h;
    if (direct && !lastResort) lastResort = direct;
    notes.push(`${entry.label}:${direct ? "POT" : ""}${h ? "HLS" : ""}${!direct && !h ? shortReason(data) : ""}`);
    if (hls) return { result: hls };
  }
  return { hls: lastResort };
}
async function resolveWithFallback(itemId, parse, { music = false } = {}) {
  const notes = [];
  let out = await tryAll(itemId, parse, notes);
  if (out.result) return out.result;
  if (out.hls) return out.hls;
  if (music) {
    for (const alt of await counterparts(itemId)) {
      notes.push("ALT");
      const o = await tryAll(alt, parse, notes);
      if (o.result) return o.result;
      if (o.hls) return o.hls;
    }
  }
  fail("unsupported", `[radio 1.0.4] ${notes.join(" ")} (BOT=network flagged)`.slice(0, 900));
}
async function resolveTrack(vid) {
  const r = await resolveWithFallback(vid, data => parsePlayback({ data }), { music: true });
  return { url: r.url, mimeType: r.mimeType, durationMs: r.durationMs, canDownload: r.canDownload };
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
  return { url: f.url, mimeType: "audio/mp4", durationMs: /^\d+$/.test(secs ?? "") ? Number(secs) * 1000 : null, canDownload: true };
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
function stationItem(s, source) {
  if (!s || !isUuid(s.stationuuid ?? "") || !streamUrl(s.url_resolved || s.url)) return null;
  const fav = typeof s.favicon === "string" && s.favicon.startsWith("https://") && hostAllowed(s.favicon, ART_HOSTS) ? s.favicon : null;
  const where = [s.state, s.country].filter(Boolean).join(", ");
  const tags = (s.tags ?? "").split(",").map(t => t.trim()).filter(t => t && t.length < 30 && !/[/:]/.test(t)).slice(0, 2).join(", ");
  const name = (s.name ?? "").trim() || "Radio station";
  return { id: `st:${s.stationuuid}`, reference: { sourceInstanceId: source, itemId: `st:${s.stationuuid}` },
    title: name, kind: "track", subtitle: ["Live", where || null, tags || null].filter(Boolean).join(" · "),
    artwork: fav, durationMs: null, playable: true, resumePositionMs: 0 };
}
function stationPage(list, source, parent, offset, rawCount) {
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


// Hand-picked, music-first stations in the spirit of Apple Music radio. Every stream checked over HTTPS (2026-12-20).
const STW = c => `https://playerservices.streamtheworld.com/api/livestream-redirect/${c}.aac`;
const C181 = c => `https://listen.181fm.com/181-${c}_128k.mp3`;
const SOMA = c => `https://ice2.somafm.com/${c}-128-mp3`;
const IHR = c => `https://stream.revma.ihrhls.com/${c}`;
const CURATED = [
  ["Hits", [
    ["z100", "Z100 New York", "Top 40 · iHeart", IHR("zc1469"), "audio/aac"],
    ["kiis", "102.7 KIIS FM Los Angeles", "Top 40 · iHeart", IHR("zc185"), "audio/aac"],
    ["977hits", ".977 Today's Hits", "Non-stop Top 40", STW("977_HITSAAC"), "audio/aac"],
    ["power181", "Power 181", "Top 40, all hits", C181("power"), "audio/mpeg"],
    ["1power", "1Power Hits", "Hit music, non-stop", "https://live.powerhitz.com/1power", "audio/mpeg"],
  ]],
  ["Throwback hits", [
    ["977-80s", ".977 The 80s", "80s hits", STW("977_80AAC"), "audio/aac"],
    ["977-90s", ".977 The 90s", "90s hits", STW("977_90AAC"), "audio/aac"],
    ["awesome80s", "Awesome 80s", "80s pop & new wave", C181("awesome80s"), "audio/mpeg"],
    ["star90s", "Star 90s", "90s pop hits", C181("star90s"), "audio/mpeg"],
    ["ch109", "Classic Hits 109", "70s to 90s hits", "https://broadcast.classichits109.com/70s-90s", "audio/mpeg"],
    ["u80s", "SomaFM Underground 80s", "80s synth & new wave", SOMA("u80s"), "audio/mpeg"],
  ]],
  ["Hip-Hop & R&B", [
    ["hot97", "Hot 97 New York", "Hip-hop & R&B", STW("WQHTFMAAC"), "audio/aac"],
    ["power105", "Power 105.1 New York", "Hip-hop & R&B · iHeart", IHR("zc1481"), "audio/aac"],
    ["power106", "Power 106 Los Angeles", "Hip-hop & R&B", STW("KPWRAAC"), "audio/aac"],
    ["hot108", "Hot 108 Jamz", "Hip-hop, R&B, non-stop", "https://live.powerhitz.com/hot108", "audio/mpeg"],
    ["beat181", "The Beat", "Hip-hop & R&B hits", C181("beat"), "audio/mpeg"],
    ["oldschool", "Old School Hip-Hop", "Classic hip-hop & R&B", C181("oldschool"), "audio/mpeg"],
  ]],
  ["Pop", [
    ["energy98", "Energy 98", "Dance-pop hits", C181("energy98"), "audio/mpeg"],
    ["office", "The Office", "Easy pop hits", C181("office"), "audio/mpeg"],
    ["poptron", "SomaFM PopTron", "Electropop & indie dance", SOMA("poptron"), "audio/mpeg"],
  ]],
  ["Country", [
    ["977country", ".977 Country", "Today's country", STW("977_COUNTRYAAC"), "audio/aac"],
    ["kickin", "Kickin' Country", "New country hits", C181("kickincountry"), "audio/mpeg"],
    ["highway", "Highway 181", "Classic country", C181("highway"), "audio/mpeg"],
  ]],
  ["Dance & Electronic", [
    ["beatblender", "SomaFM Beat Blender", "Deep house & downtempo", SOMA("beatblender"), "audio/mpeg"],
    ["thetrip", "SomaFM The Trip", "Progressive house & trance", SOMA("thetrip"), "audio/mpeg"],
    ["party181", "Party 181", "Club & party hits", C181("party"), "audio/mpeg"],
    ["techno181", "Techno Club", "Techno & house", C181("technoclub"), "audio/mpeg"],
    ["dubstep", "SomaFM Dub Step Beyond", "Dubstep & bass", SOMA("dubstep"), "audio/mpeg"],
  ]],
  ["Chill & Lo-fi", [
    ["groovesalad", "SomaFM Groove Salad", "Ambient & downtempo", SOMA("groovesalad"), "audio/mpeg"],
    ["lofi247", "Lofi 24/7", "Lo-fi beats", "https://usa9.fastcast4u.com/proxy/jamz?mp=/1", "audio/mpeg"],
    ["fluid", "SomaFM Fluid", "Instrumental hip-hop", SOMA("fluid"), "audio/mpeg"],
    ["lush", "SomaFM Lush", "Mellow vocals", SOMA("lush"), "audio/mpeg"],
    ["rpmellow", "Radio Paradise Mellow", "Mellow mix, no ads", "https://stream.radioparadise.com/mellow-128", "audio/aac"],
    ["chilled", "Chilled", "Chill-out mix", C181("chilled"), "audio/mpeg"],
  ]],
  ["Indie & Alternative", [
    ["kexp", "KEXP Seattle", "Indie & alternative", "https://kexp.streamguys1.com/kexp160.aac", "audio/aac"],
    ["kcrw", "KCRW Eclectic 24", "Eclectic music, 24/7", "https://streams.kcrw.com/e24_mp3", "audio/mpeg"],
    ["nts1", "NTS Radio 1", "Underground & eclectic", "https://stream-relay-geo.ntslive.net/stream", "audio/mpeg"],
    ["indiepop", "SomaFM Indie Pop Rocks", "Indie pop", SOMA("indiepop"), "audio/mpeg"],
    ["alt987", "ALT 98.7 Los Angeles", "Alternative · iHeart", IHR("zc201"), "audio/aac"],
    ["kroq", "106.7 KROQ", "Alternative rock", "https://live.amperwave.net/direct/audacy-kroqfmaac-imc", "audio/aac"],
    ["977alt", ".977 Alternative", "Alternative hits", STW("977_ALTERNAAC"), "audio/aac"],
  ]],
  ["Rock", [
    ["rprock", "Radio Paradise Rock", "Rock mix, no ads", "https://stream.radioparadise.com/rock-128", "audio/aac"],
    ["rock181", "Rock 181", "Rock hits", C181("rock"), "audio/mpeg"],
    ["977classrock", ".977 Classic Rock", "Classic rock", STW("977_CLASSROCKAAC"), "audio/aac"],
    ["rpmain", "Radio Paradise Main Mix", "Rock, indie & more", "https://stream.radioparadise.com/aac-128", "audio/aac"],
  ]],
];
const CURATED_BY_ID = new Map(CURATED.flatMap(([row, list]) => list.map(s => [s[0], { row, s }])));
function curatedItem(source, [key, name, sub]) {
  return { id: `cu:${key}`, reference: { sourceInstanceId: source, itemId: `cu:${key}` }, title: name, kind: "track",
    subtitle: `Live · ${sub}`, artwork: null, durationMs: null, playable: true, resumePositionMs: 0 };
}

// ---------- Browse tree ----------
const GENRES = [["top 40", "Top 40"], ["hip hop", "Hip-Hop"], ["rnb", "R&B"], ["pop", "Pop"], ["country", "Country"], ["dance", "Dance"], ["house", "House"], ["chillout", "Chill"], ["lofi", "Lo-fi"], ["indie", "Indie"], ["alternative", "Alternative"], ["rock", "Rock"], ["80s", "80s"], ["90s", "90s"], ["jazz", "Jazz"]];
const SEEDS = [
  ["CmThpha4Hoo", "Last Last", "Burna Boy", "Afrobeats"], ["T4G5uTd72EM", "Lonely At The Top", "Asake", "Street-pop"],
  ["DKrelwjugQA", "Calm Down", "Rema", "Afropop"], ["x-7vaXjJgOI", "Too Faithful", "Moses Bliss", "Gospel"],
  ["tQiNQL-FEgU", "Free Mind", "Tems", "Alté & R&B"], ["4UFiBRHtxyQ", "Unavailable", "Davido", "Afrobeats"],
];
const folder = (source, id, title, subtitle = null) => ({ id, reference: { sourceInstanceId: source, itemId: id }, title, kind: "collection",
  subtitle, artwork: null, durationMs: null, playable: false, resumePositionMs: 0 });

function parseCursor(cursor, parent) {
  if (cursor.length > 32768) fail("invalid_path", "Cursor too large");
  let c; try { c = JSON.parse(cursor); } catch { fail("invalid_path", "Invalid cursor"); }
  if (!c || c.parent !== parent || !Number.isSafeInteger(c.offset ?? 0) || c.offset < 0 || c.offset > 100000) fail("invalid_path", "Cursor belongs to another folder");
  return c;
}

// Home is fully static: no network calls until the user opens something.
function home(source) {
  const items = []; const sections = [];
  const add = (title, list) => { if (list.length) { items.push(...list); sections.push({ title, itemIds: list.map(i => i.id) }); } };
  add("Song radio", SEEDS.map(([vid, title, artist, genre]) => ({ id: `radio:${vid}`, reference: { sourceInstanceId: source, itemId: `radio:${vid}` },
    title: `${title} Radio`, kind: "collection", subtitle: `Station · ${artist} · ${genre}`, artwork: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
    durationMs: null, playable: false, resumePositionMs: 0 })));
  const seen = new Set();
  for (const [row, list] of CURATED) add(row, list.filter(s => !seen.has(s[3]) && seen.add(s[3])).map(s => curatedItem(source, s)));
  add("More stations", [folder(source, "top", "Top worldwide", "Most loved stations"), ...GENRES.map(([t, n]) => folder(source, `tag:${t}`, n, "Live stations"))]);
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
  if (itemId.startsWith("cu:")) {
    const c = CURATED_BY_ID.get(itemId.slice(3)); if (!c) fail("invalid_path", "Station ID");
    return { url: c.s[3], mimeType: c.s[4], durationMs: null, canDownload: false };
  }
  if (itemId.startsWith("st:")) {
    const id = itemId.slice(3); if (!isUuid(id)) fail("invalid_path", "Station ID");
    const list = await rb(`stations/byuuid/${id}`);
    const s = Array.isArray(list) ? list[0] : null;
    const url = streamUrl(s?.url_resolved || s?.url);
    if (!url) fail("unsupported", "This station's stream isn't available");
    const codec = (s.codec ?? "").toUpperCase();
    const mimeType = s.hls || /\.m3u8(\?|$)/i.test(url) ? "application/vnd.apple.mpegurl" : codec.includes("AAC") ? "audio/aac" : codec.includes("OGG") ? "audio/ogg" : "audio/mpeg";
    return { url, mimeType, durationMs: null, canDownload: false };
  }
  if (!isVideoId(itemId)) fail("invalid_path", "Unknown item");
  return resolveTrack(itemId);
}

// Up next: a song keeps its radio going; a station suggests similar live stations.
export async function related({ sourceInstanceId, itemId, cursor = null }) {
  if (isVideoId(itemId)) return songRadio(sourceInstanceId, itemId, cursor);
  if (itemId.startsWith("cu:")) {
    const c = CURATED_BY_ID.get(itemId.slice(3));
    const list = c ? CURATED.find(r => r[0] === c.row)[1].filter(s => s[0] !== c.s[0]).map(s => curatedItem(sourceInstanceId, s)) : [];
    return { items: list, sections: [], nextCursor: null };
  }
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
