"use strict";
/**
 * .movie — download a full movie of ANY size (up to MOVIE_MAX_GB, default 10 GB) and send it on WhatsApp.
 *
 *   .movie <direct link>   any direct video link (.mp4 / .mkv / .avi ...) or YouTube / Dailymotion / Vimeo link
 *   .movie <movie name>    searches YouTube, Dailymotion, and Archive.org with automatic fallback
 *
 * WhatsApp accepts up to 2 GB per file, so larger movies are split automatically into playable parts (~1.9 GB each).
 */
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { pipeline } = require("stream/promises");
const kit = require("../utils/mediaKit");
const { resolveMp4, isYouTubeUrl } = require("../utils/ytSearch");

const MB = 1024 * 1024;
const GB = 1024 * MB;
const PART_MAX = (parseInt(process.env.MOVIE_PART_MB || "1900", 10) || 1900) * MB;
const MAX_BYTES = (parseFloat(process.env.MOVIE_MAX_GB || "10") || 10) * GB;
const VIDEO_EXT = /\.(mp4|mkv|webm|avi|mov|m4v|ts|flv|wmv|mpg|mpeg|3gp)$/i;
let busy = false;

const human = (b) => (b >= GB ? (b / GB).toFixed(2) + " GB" : (b / MB).toFixed(0) + " MB");
const safeName = (t) => String(t || "movie").replace(/[\/\\:*?"<>|\n\r]/g, "").trim().slice(0, 100) || "movie";
const mimeFor = (ext) => ({ ".mkv": "video/x-matroska", ".webm": "video/webm", ".avi": "video/x-msvideo", ".mov": "video/quicktime" }[ext] || "video/mp4");

function freeBytes(dir) {
  try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch (_) { return Infinity; }
}

const fmtDuration = (sec) => {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};

const words = (t) =>
  String(t || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\u0600-\u06ff\u0900-\u097f ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !["full", "movie", "film", "hd", "the", "official", "hindi", "urdu", "new", "dubbed", "dabbed", "4k"].includes(w));

function matchScore(query, title) {
  const q = words(query);
  const t = new Set(words(title));
  if (!q.length) return 0;
  return q.filter((w) => t.has(w)).length / q.length;
}

/** Search YouTube for full movies (45+ minutes). */
async function searchYouTube(query) {
  const yts = require("yt-search");
  const seen = new Map();
  for (const q of [query + " full movie", query + " movie", query]) {
    try {
      const r = await yts(q);
      for (const v of (r && r.videos) || []) if (!seen.has(v.videoId)) seen.set(v.videoId, v);
    } catch (_) {}
    const good = [...seen.values()]
      .map((v) => ({ v, score: matchScore(query, v.title) }))
      .filter((x) => x.score >= 0.5 && (x.v.seconds || 0) >= 45 * 60 && !/review|breakdown|explained|reaction|trailer|recap|spoof|scene|song|story in/i.test(x.v.title))
      .sort((a, b) => b.score - a.score || (b.v.views || 0) - (a.v.views || 0));
    if (good.length) {
      const v = good[0].v;
      return { source: "YouTube", title: v.title, url: v.url, thumb: v.thumbnail || v.image, duration: v.timestamp, views: v.views, author: v.author && v.author.name };
    }
  }
  return null;
}

/** Search Dailymotion for full movies (30+ minutes) — works on cloud servers with zero cookies. */
async function searchDailymotion(query) {
  for (const q of [query + " full movie", query]) {
    try {
      const r = await axios.get("https://api.dailymotion.com/videos", {
        params: {
          search: q,
          fields: "id,title,duration,thumbnail_480_url,views_total,url,owner.screenname",
          longer_than: 30,
          limit: 10,
        },
        timeout: 15000,
      });
      const list = (r.data && r.data.list) || [];
      const good = list
        .map((v) => ({ v, score: matchScore(query, v.title) }))
        .filter((x) => x.score >= 0.5 && (x.v.duration || 0) >= 30 * 60 && !/review|reaction|trailer|recap|promo/i.test(x.v.title))
        .sort((a, b) => b.score - a.score || (b.v.duration || 0) - (a.v.duration || 0));
      if (good.length) {
        const v = good[0].v;
        return {
          source: "Dailymotion",
          title: v.title,
          url: v.url || "https://www.dailymotion.com/video/" + v.id,
          thumb: v.thumbnail_480_url || null,
          duration: fmtDuration(v.duration),
          views: v.views_total || null,
          author: v["owner.screenname"] || null,
        };
      }
    } catch (_) {}
  }
  return null;
}

/** Search Archive.org public movie library. */
async function searchArchive(query) {
  const q = `title:(${query}) AND mediatype:(movies)`;
  try {
    const r = await axios.get("https://archive.org/advancedsearch.php", {
      params: { q, "fl[]": ["identifier", "title"], "sort[]": "downloads desc", rows: 8, output: "json" },
      timeout: 20000,
    });
    const docs = (r.data && r.data.response && r.data.response.docs) || [];
    for (const d of docs) {
      const t = Array.isArray(d.title) ? d.title[0] : d.title;
      if (matchScore(query, t) < 0.5) continue;
      try {
        const meta = await axios.get("https://archive.org/metadata/" + encodeURIComponent(d.identifier), { timeout: 20000 });
        const files = (meta.data && meta.data.files) || [];
        const vids = files.filter((f) => VIDEO_EXT.test(f.name || "") && f.source !== "metadata" && parseInt(f.size || "0", 10) > 20 * MB);
        if (!vids.length) continue;
        vids.sort((a, b) => (/\.mp4$/i.test(b.name) - /\.mp4$/i.test(a.name)) || parseInt(b.size, 10) - parseInt(a.size, 10));
        const f = vids[0];
        return {
          source: "Archive.org",
          title: t || d.identifier,
          url: "https://archive.org/download/" + encodeURIComponent(d.identifier) + "/" + f.name.split("/").map(encodeURIComponent).join("/"),
          size: parseInt(f.size || "0", 10),
          direct: true,
        };
      } catch (_) {}
    }
  } catch (_) {}
  return null;
}

/** Stream a direct video link to disk. Returns { file, bytes, name } or null if URL is HTML/JSON. */
async function directDownload(url, dir, onProgress) {
  const res = await axios.get(url, {
    responseType: "stream",
    timeout: 60000,
    maxRedirects: 10,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    headers: { "User-Agent": kit.UA || "Mozilla/5.0", Accept: "*/*" },
  });
  const ctype = String(res.headers["content-type"] || "");
  if (/text\/html|application\/json|text\/plain/i.test(ctype)) { res.data.destroy(); return null; }
  const total = parseInt(res.headers["content-length"] || "0", 10);
  if (total && total > MAX_BYTES) {
    res.data.destroy();
    throw new Error("Movie is " + human(total) + " — server limit is " + human(MAX_BYTES) + " (set MOVIE_MAX_GB to increase it)");
  }
  if (total && freeBytes(dir) < total * 1.1) {
    res.data.destroy();
    throw new Error("Not enough free disk space on the server for a " + human(total) + " movie");
  }
  let ext = "";
  try { ext = path.extname(new URL(res.request.res.responseUrl || url).pathname).toLowerCase(); } catch (_) {}
  const cd = String(res.headers["content-disposition"] || "");
  const cdName = (/filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd) || [])[1];
  if (cdName && VIDEO_EXT.test(cdName)) ext = path.extname(decodeURIComponent(cdName)).toLowerCase();
  if (!VIDEO_EXT.test("x" + ext)) ext = /matroska/i.test(ctype) ? ".mkv" : /webm/i.test(ctype) ? ".webm" : ".mp4";
  const file = path.join(dir, "movie" + ext);
  let got = 0;
  res.data.on("data", (c) => {
    got += c.length;
    if (got > MAX_BYTES) res.data.destroy(new Error("Movie exceeds the " + human(MAX_BYTES) + " limit"));
    if (onProgress) onProgress(got, total);
  });
  await pipeline(res.data, fs.createWriteStream(file));
  if (got < 1024 * 1024) throw new Error("The link did not return a valid movie file");
  return { file, bytes: got, name: cdName ? decodeURIComponent(cdName) : null };
}

async function ytdlpDownload(url, dir, onProgress) {
  const yt = require("../utils/ytdlp");
  const file = await yt.download(url, {
    dir,
    kind: /youtu/i.test(url) ? "youtube" : "other",
    format: "bv*[height<=720]+ba/b[height<=720]/b",
    maxBytes: MAX_BYTES,
    timeoutMs: 3 * 60 * 60 * 1000,
    onProgress: (p) => onProgress && onProgress(p.percent),
  });
  return { file, bytes: fs.statSync(file).size };
}

/** Download a YouTube movie using verified proxied APIs first (zero cookies), then yt-dlp. */
async function downloadYouTubeMovie(url, dir, title, progress) {
  const errs = [];
  try {
    const resolved = await resolveMp4(url);
    if (resolved && resolved.downloadUrl) {
      const got = await directDownload(resolved.downloadUrl, dir, (n, t) =>
        progress("🎬 *" + title + "*\n📥 Downloading: " + human(n) + (t ? " / " + human(t) + " (" + Math.floor((n / t) * 100) + "%)" : "")),
      );
      if (got) return got;
    }
  } catch (e) {
    errs.push("API: " + (e && e.message));
  }
  try {
    return await ytdlpDownload(url, dir, (p) => progress("🎬 *" + title + "*\n📥 Downloading: " + Math.floor(p) + "%"));
  } catch (e) {
    errs.push("yt-dlp: " + (e && e.message));
  }
  throw new Error(errs.join(" | "));
}

/** Cut a large video into playable parts of <= PART_MAX each (stream copy, no quality loss). */
async function splitVideo(file, size, dir) {
  let seconds = 0;
  try { const info = await kit.probe(file); seconds = info && info.seconds; } catch (_) {}
  const ext = path.extname(file) || ".mp4";
  if (seconds > 0) {
    const parts = Math.ceil(size / (PART_MAX * 0.9));
    const segTime = Math.floor(seconds / parts);
    const pattern = path.join(dir, "part_%03d" + ext);
    try {
      await kit.ff(
        [
          "-y", "-i", file, "-map", "0:v?", "-map", "0:a?", "-c", "copy", "-f", "segment",
          "-segment_time", String(segTime), "-reset_timestamps", "1",
          ...(ext === ".mp4" ? ["-segment_format_options", "movflags=+faststart"] : []),
          pattern,
        ],
        2 * 60 * 60 * 1000,
      );
      const out = fs.readdirSync(dir).filter((f) => /^part_\d+/.test(f)).sort().map((f) => path.join(dir, f));
      if (out.length && out.every((f) => fs.statSync(f).size <= PART_MAX * 1.05)) {
        try { fs.unlinkSync(file); } catch (_) {}
        return { files: out, playable: true };
      }
      out.forEach((f) => { try { fs.unlinkSync(f); } catch (_) {} });
    } catch (e) { console.error("[movie] ffmpeg split failed:", e.message); }
  }
  const files = [];
  const fd = fs.openSync(file, "r");
  try {
    let pos = 0, i = 1;
    while (pos < size) {
      const out = path.join(dir, path.basename(file) + "." + String(i).padStart(3, "0"));
      await pipeline(fs.createReadStream(null, { fd, start: pos, end: Math.min(size, pos + PART_MAX) - 1, autoClose: false }), fs.createWriteStream(out));
      files.push(out);
      pos += PART_MAX;
      i++;
    }
  } finally { fs.closeSync(fd); }
  try { fs.unlinkSync(file); } catch (_) {}
  return { files, playable: false };
}

module.exports = {
  name: "movie",
  aliases: ["moviedl", "film", "mdl", "moviedownload"],
  description: "Download a full movie of any size (up to 10 GB). Usage: .movie <movie name> | .movie <link>",
  category: "download",
  async execute(sock, msg, args = []) {
    const jid = msg.key.remoteJid;
    const reply = (text) => sock.sendMessage(jid, { text }, { quoted: msg });
    const input = args.join(" ").trim();
    if (!input) {
      return reply(
        "🎬 *MOVIE DOWNLOADER*\n\n" +
        "• *.movie <movie name>* — searches YouTube, Dailymotion & Archive.org\n" +
        "• *.movie <direct link>* — downloads any .mp4 / .mkv or video site link\n\n" +
        "✅ Supports any size up to " + human(MAX_BYTES) + "\n" +
        "📦 Movies over 2 GB are automatically split into playable parts.",
      );
    }
    if (busy) return reply("⏳ Another movie is currently downloading. Please wait until it finishes.");
    busy = true;
    const dir = kit.makeDir("movie");
    let status = null;
    let lastEdit = 0;
    const progress = async (text) => {
      const now = Date.now();
      if (now - lastEdit < 8000) return;
      lastEdit = now;
      try {
        if (status) await sock.sendMessage(jid, { text, edit: status.key });
        else status = await sock.sendMessage(jid, { text }, { quoted: msg });
      } catch (_) {}
    };

    try {
      try { await sock.sendMessage(jid, { react: { text: "⏳", key: msg.key } }); } catch (_) {}
      let title = "Movie";
      let got = null;
      const isUrl = /^https?:\/\//i.test(input);

      if (isUrl) {
        lastEdit = 0;
        await progress("📥 Starting download...");
        if (isYouTubeUrl(input)) {
          got = await downloadYouTubeMovie(input, dir, "Movie", progress);
        } else {
          got = await directDownload(input, dir, (n, t) =>
            progress("📥 Downloading: " + human(n) + (t ? " / " + human(t) + " (" + Math.floor((n / t) * 100) + "%)" : "")),
          );
          if (!got) got = await ytdlpDownload(input, dir, (p) => progress("📥 Downloading: " + Math.floor(p) + "%"));
        }
        title = safeName(
          got.name
            ? got.name.replace(VIDEO_EXT, "")
            : decodeURIComponent(path.basename(new URL(input).pathname)).replace(VIDEO_EXT, "") || "Movie",
        );
      } else {
        lastEdit = 0;
        await progress("🔎 Searching for *" + input + "*...");
        const [ytFound, dmFound, arFound] = await Promise.all([
          searchYouTube(input).catch(() => null),
          searchDailymotion(input).catch(() => null),
          searchArchive(input).catch(() => null),
        ]);
        const candidates = [ytFound, dmFound, arFound].filter(Boolean);
        if (!candidates.length) {
          throw new Error('Could not find a full movie named "' + input + '". Check the spelling or send a direct link: .movie <link>');
        }

        const primary = candidates[0];
        title = safeName(primary.title);
        const info =
          "🎬 *" + primary.title + "*\n\n" +
          "🌐 *Source:* " + primary.source +
          (primary.duration ? "\n⏱️ *Duration:* " + primary.duration : "") +
          (primary.author ? "\n📺 *Channel:* " + primary.author : "") +
          (primary.views ? "\n👁️ *Views:* " + Number(primary.views).toLocaleString("en-US") : "") +
          (primary.size ? "\n📦 *Size:* " + human(primary.size) : "") +
          "\n\n📥 Download has started, please wait...\n\n> _MARCO X WAQAR MD_";
        try {
          if (primary.thumb) await sock.sendMessage(jid, { image: { url: primary.thumb }, caption: info }, { quoted: msg });
          else await reply(info);
        } catch (_) { await reply(info); }

        const errors = [];
        for (const cand of candidates) {
          title = safeName(cand.title);
          try {
            if (cand.direct) {
              got = await directDownload(cand.url, dir, (n, t) =>
                progress("🎬 *" + title + "*\n📥 Downloading: " + human(n) + (t ? " / " + human(t) + " (" + Math.floor((n / t) * 100) + "%)" : "")),
              );
            } else if (cand.source === "YouTube") {
              got = await downloadYouTubeMovie(cand.url, dir, title, progress);
            } else {
              got = await ytdlpDownload(cand.url, dir, (p) => progress("🎬 *" + title + "*\n📥 Downloading (" + cand.source + "): " + Math.floor(p) + "%"));
            }
            if (got) break;
          } catch (e) {
            console.error("[movie] " + cand.source + " failed:", e && e.message);
            errors.push(cand.source + ": " + (e && e.message));
          }
        }
        if (!got) {
          throw new Error("All sources failed — " + errors.slice(0, 2).join(" | "));
        }
      }

      const size = fs.statSync(got.file).size;
      const ext = path.extname(got.file).toLowerCase() || ".mp4";
      let files = [got.file];
      let playable = true;
      if (size > PART_MAX) {
        lastEdit = 0;
        await progress("✂️ Movie is " + human(size) + " — splitting into playable parts of max 1.9 GB...");
        ({ files, playable } = await splitVideo(got.file, size, dir));
      }
      lastEdit = 0;
      await progress("📤 Sending " + (files.length > 1 ? files.length + " parts" : "the movie") + " (" + human(size) + ")...");
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const partTag = files.length > 1 ? " - Part " + (i + 1) + " of " + files.length : "";
        const fileName = playable ? title + partTag + path.extname(f) : path.basename(f).replace(/^movie/, title);
        await sock.sendMessage(
          jid,
          {
            document: { url: f },
            mimetype: playable ? mimeFor(path.extname(f).toLowerCase() || ext) : "application/octet-stream",
            fileName,
            caption:
              "🎬 *" + title + "*" + partTag +
              "\n📦 " + human(fs.statSync(f).size) +
              (i === 0 && !playable ? "\n\nℹ️ Join the parts with 7-Zip (open the .001 file) to play the movie." : "") +
              "\n\n> _MARCO X WAQAR MD_",
          },
          { quoted: msg },
        );
        try { fs.unlinkSync(f); } catch (_) {}
      }
      try { await sock.sendMessage(jid, { react: { text: "✅", key: msg.key } }); } catch (_) {}
    } catch (e) {
      console.error("[movie]", e && e.message);
      try { await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }); } catch (_) {}
      await reply("❌ Could not download the movie: " + ((e && e.message) || "Unknown error"));
    } finally {
      busy = false;
      kit.rmDir(dir);
    }
  },
};
