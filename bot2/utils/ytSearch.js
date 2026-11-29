"use strict";
/**
 * YouTube search and MP4 resolver shared by .video, .video2, and .movie.
 * Uses yt-search / Keith for search, multiple verified HTTP resolvers for downloads
 * (prioritizing proxied CDN streams that work on cloud server IPs without cookies),
 * and local yt-dlp as a fallback.
 */
const axios = require("axios");
const yts = require("yt-search");
const fs = require("fs");
const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);
const { KEITH_BASE } = require("../config/apis");

const YT_RE = /(?:youtube\.com|youtu\.be)/i;
const YT_HOST_RE = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)$/i;
const UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36";
const timeout = (ms) => ({ timeout: ms, headers: { "User-Agent": UA } });

function isYouTubeUrl(value) {
  try {
    const u = new URL(value);
    return /^https?:$/.test(u.protocol) && YT_HOST_RE.test(u.hostname);
  } catch (_) { return false; }
}

async function searchViaYtSearch(query) {
  const r = await yts(query);
  const v = (r && r.videos && r.videos[0]) || null;
  if (!v || !isYouTubeUrl(v.url)) return null;
  return { url: v.url, title: v.title || "YouTube Video" };
}

async function searchViaKeith(query) {
  const r = await axios.get(KEITH_BASE + "/search/yts?query=" + encodeURIComponent(query), timeout(20000));
  const list = r.data && r.data.result;
  if (!Array.isArray(list)) return null;
  const v = list.find((item) => item && isYouTubeUrl(item.url));
  return v ? { url: v.url, title: v.title || "YouTube Video" } : null;
}

async function searchVideo(query) {
  if (YT_RE.test(query) && isYouTubeUrl(query)) {
    let title = "YouTube Video";
    try {
      const id = (query.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/) || [])[1];
      if (id) { const v = await yts({ videoId: id }); if (v && v.title) title = v.title; }
    } catch (_) {}
    return { url: query, title };
  }
  for (const fn of [searchViaYtSearch, searchViaKeith]) {
    try { const res = await fn(query); if (res) return res; }
    catch (e) { console.error("[YTSEARCH]", fn.name, "failed:", e.message); }
  }
  return null;
}

const SRC_TIMEOUT_MS = 25000;

function collectLinks(node, out, path = "") {
  if (node == null) return;
  if (typeof node === "string") {
    if (/^https?:\/\//i.test(node)) out.push({ url: node, path });
    return;
  }
  if (Array.isArray(node)) return node.forEach((v, i) => collectLinks(v, out, path + "." + i));
  if (typeof node === "object") {
    const hints = Object.entries(node)
      .filter(([k, v]) => /^(type|mime_?type|format|extension|kind|media_?type)$/i.test(k) && typeof v === "string")
      .map(([, v]) => v.toLowerCase()).join(" ");
    for (const [k, v] of Object.entries(node)) collectLinks(v, out, [path, hints, k].filter(Boolean).join("."));
  }
}

function isHttpUrl(value) {
  try { const u = new URL(value); return u.protocol === "https:" || u.protocol === "http:"; }
  catch (_) { return false; }
}

function pickLink(body) {
  let parsed = body;
  if (typeof body === "string") {
    try { parsed = JSON.parse(body); } catch (_) { return null; }
    if (typeof parsed === "string") { try { parsed = JSON.parse(parsed); } catch (_) {} }
  }
  const found = [];
  collectLinks(parsed, found);
  const candidates = found.filter(({ url, path }) =>
    isHttpUrl(url) && !/youtube\.com\/(?:watch|shorts|embed)|youtu\.be\//i.test(url) &&
    !/thumbnail|thumb|image|avatar|cover|poster|\.jpe?g(?:\?|$)|\.png(?:\?|$)|\.webp(?:\?|$)/i.test(path + " " + url),
  );
  const score = ({ url, path }) =>
    (/video|mp4|download|direct|media|url|result/i.test(path) ? 2 : 0) +
    (/savetube|cdn\d+/i.test(url) ? 4 : 0) +
    (/\.mp4(?:\?|$)|mime.?type=video/i.test(url) ? 3 : 0);
  candidates.sort((a, b) => score(b) - score(a));
  return candidates[0]?.url || null;
}

/** Verify that a resolved download URL actually serves video bytes (not an HTML error or HTTP 403). */
async function verifyVideoStream(url) {
  const res = await axios.get(url, {
    responseType: "stream",
    timeout: 15000,
    maxRedirects: 6,
    headers: { "User-Agent": UA, Range: "bytes=0-2047", Accept: "*/*" },
    validateStatus: () => true,
  });
  try { res.data.destroy(); } catch (_) {}
  if (res.status < 200 || res.status >= 300) throw new Error("stream HTTP " + res.status);
  const ct = String(res.headers["content-type"] || "").toLowerCase();
  if (/text\/html|application\/json|text\/plain/.test(ct)) throw new Error("stream returned " + ct);
  return url;
}

async function viaKeithVideo(url) {
  const r = await axios.get(KEITH_BASE + "/download/video?url=" + encodeURIComponent(url), timeout(30000));
  const link = pickLink(r.data);
  if (!link) throw new Error("Keith /download/video returned no URL");
  return verifyVideoStream(link);
}

async function viaKeithFallback(url) {
  const endpoints = ["/download/ytmp4?url=", "/download/mp4?url="];
  let lastErr;
  for (const ep of endpoints) {
    try {
      const r = await axios.get(KEITH_BASE + ep + encodeURIComponent(url), timeout(SRC_TIMEOUT_MS));
      const link = pickLink(r.data);
      if (link) return await verifyVideoStream(link);
      lastErr = new Error("no valid media URL in response");
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("Keith returned no streamable video URL");
}

async function viaGeneric(base, url) {
  const r = await axios.get(base + encodeURIComponent(url), timeout(SRC_TIMEOUT_MS));
  const link = pickLink(r.data);
  if (!link) throw new Error("no valid media URL in response");
  return verifyVideoStream(link);
}

async function viaLocalYtDlp(url) {
  const args = ["--no-warnings", "--no-playlist", "--format", "best[ext=mp4]/best", "--get-url", url];
  const candidates = [];
  if (process.env.YT_DLP_PATH) candidates.push([process.env.YT_DLP_PATH, args]);
  try {
    const bundled = require("youtube-dl-exec").constants.YOUTUBE_DL_PATH;
    if (bundled && fs.existsSync(bundled)) candidates.push([bundled, args]);
  } catch (_) {}
  candidates.push(["yt-dlp", args], ["python3", ["-m", "yt_dlp", ...args]]);
  let lastErr;
  for (const [bin, argv] of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, argv, { timeout: 45000, maxBuffer: 1024 * 1024, windowsHide: true });
      const link = String(stdout || "").trim().split(/\r?\n/).find(isHttpUrl);
      if (link) return await verifyVideoStream(link);
      lastErr = new Error("yt-dlp returned no direct video URL");
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("yt-dlp unavailable");
}

const SOURCES = [
  { name: "Keith-Video", resolve: (url) => viaKeithVideo(url) },
  { name: "Keith-MP4", resolve: (url) => viaKeithFallback(url) },
  { name: "DavidCyril", resolve: (url) => viaGeneric("https://apis.davidcyriltech.my.id/download/ytmp4?url=", url) },
  { name: "local yt-dlp", resolve: viaLocalYtDlp },
];

async function resolveMp4(url) {
  if (!isYouTubeUrl(url)) throw new Error("Only public YouTube video links are supported.");
  return new Promise((resolve, reject) => {
    let pending = SOURCES.length;
    let settled = false;
    const errs = [];
    for (const source of SOURCES) {
      Promise.resolve().then(() => source.resolve(url)).then((downloadUrl) => {
        if (!isHttpUrl(downloadUrl)) throw new Error("invalid download URL");
        if (!settled) {
          settled = true;
          resolve({ downloadUrl, source: source.name });
        }
      }).catch((e) => {
        const status = e.response && e.response.status;
        errs.push(source.name + ": " + (status === 429 ? "rate-limited" : status ? "HTTP " + status : (e.message || "failed")));
        if (--pending === 0 && !settled) reject(new Error(errs.join(" | ") || "no download source available"));
      });
    }
  });
}

module.exports = { searchVideo, resolveMp4, verifyVideoStream, YT_RE, isYouTubeUrl, pickLink };
