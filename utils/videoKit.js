"use strict";
/**
 * videoKit - builds MP4 videos with sound and WhatsApp voice notes for Islamic & Reaction commands.
 *  - voice(text, lang)             -> mp3 Buffer (Google TTS, English by default)
 *  - urduVoice(text, lang)         -> alias for voice(text, lang)
 *  - gifToVideo(gifUrl, audioBuf)  -> mp4 Buffer (source video/GIF; source audio preserved)
 *  - imageToVideo(imgBuf, audio)   -> mp4 Buffer (still picture with slow zoom + audio)
 *  - joinAudio([buf, buf])         -> mp3 Buffer
 *  - toVoiceNote(buf)              -> { audio, mimetype, ptt }
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const axios = require("axios");

function ffmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const p = require("ffmpeg-static");
    if (p && fs.existsSync(p)) return p;
  } catch (_) {}
  return "ffmpeg";
}

function ff(args, timeout = 120000) {
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegBin(),
      ["-hide_banner", "-loglevel", "error", "-y", ...args],
      { timeout, maxBuffer: 20 * 1024 * 1024 },
      (err, _o, se) => {
        if (err) return reject(new Error(String(se || err.message).trim().slice(-240)));
        resolve();
      },
    );
  });
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mwvid-"));
}

function clean(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

async function getBuffer(url, timeout = 35000, maxBytes = 60 * 1024 * 1024) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await axios.get(url, {
        responseType: "arraybuffer",
        timeout,
        maxRedirects: 6,
        maxContentLength: maxBytes,
        maxBodyLength: maxBytes,
        headers: { "User-Agent": "MarcoXWaqarBot/1.0 (+whatsapp)" },
      });
      const buf = Buffer.from(r.data);
      if (!buf.length) throw new Error("Empty response body");
      return buf;
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 700));
    }
  }
  throw last;
}

/** Download up to `maxBytes` of a remote audio file to disk (avoids ffmpeg-static HTTPS errors). */
async function downloadAudioSnippet(url, destFile, maxBytes = 2 * 1024 * 1024, timeout = 30000) {
  const res = await axios.get(url, {
    responseType: "stream",
    timeout,
    maxRedirects: 6,
    headers: { "User-Agent": "MarcoXWaqarBot/1.0 (+whatsapp)" },
  });
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destFile);
    let written = 0;
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      try { res.data.destroy(); } catch (_) {}
      out.end(() => (err ? reject(err) : resolve()));
    };
    res.data.on("data", (chunk) => {
      if (done) return;
      const left = maxBytes - written;
      if (left <= 0) return finish();
      const slice = chunk.length > left ? chunk.subarray(0, left) : chunk;
      out.write(slice);
      written += slice.length;
      if (written >= maxBytes) finish();
    });
    res.data.on("end", () => finish());
    res.data.on("error", (e) => finish(written > 32 * 1024 ? null : e));
    out.on("error", (e) => finish(e));
  });
  if (!fs.existsSync(destFile) || fs.statSync(destFile).size < 8 * 1024) {
    throw new Error("Could not download audio stream");
  }
  return destFile;
}

async function getJson(url, timeout = 20000) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      return (await axios.get(url, { timeout, headers: { "User-Agent": "MarcoXWaqarBot/1.0 (+whatsapp)" } })).data;
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 700));
    }
  }
  throw last;
}

/** Text to speech (English by default). Long text is split automatically. */
async function voice(text, lang = "en") {
  const tts = require("google-tts-api");
  const clip = String(text || "").replace(/[*_~`>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 900);
  if (!clip) throw new Error("Empty voice text");
  const parts = await tts.getAllAudioBase64(clip, {
    lang,
    slow: false,
    host: "https://translate.google.com",
    splitPunct: ",.!?;:",
  });
  return Buffer.concat(parts.map((p) => Buffer.from(p.base64, "base64")));
}

/** Microsoft Edge neural TTS (real Pakistani Urdu / Arabic voices). Needs the msedge-tts package. */
async function edgeTts(text, voiceName) {
  const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");
  const t = new MsEdgeTTS();
  await t.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const r = await t.toStream(text);
  const stream = r && r.audioStream ? r.audioStream : r;
  return await new Promise((resolve, reject) => {
    const chunks = [];
    const timer = setTimeout(() => reject(new Error("Edge TTS timeout")), 30000);
    stream.on("data", (d) => chunks.push(d));
    stream.on("end", () => { clearTimeout(timer); chunks.length ? resolve(Buffer.concat(chunks)) : reject(new Error("Edge TTS empty")); });
    stream.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

function cleanClip(text, max) {
  return String(text || "").replace(/[*_~`>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Natural Pakistani Urdu voice (ur-PK-AsadNeural, male). Falls back to Google Urdu. */
async function urduVoice(text, voiceName = process.env.URDU_VOICE || "ur-PK-AsadNeural") {
  const clip = cleanClip(text, 2500);
  if (!clip) throw new Error("Empty voice text");
  try {
    return await edgeTts(clip, voiceName);
  } catch (e) {
    console.error("[videoKit] edge urdu tts failed, using google:", e && e.message);
    return voice(clip, "ur");
  }
}

/** Arabic voice (ar-SA-HamedNeural). Falls back to Google Arabic. */
async function arabicVoice(text) {
  const clip = cleanClip(text, 2500);
  if (!clip) throw new Error("Empty voice text");
  try {
    return await edgeTts(clip, "ar-SA-HamedNeural");
  } catch (e) {
    return voice(clip, "ar");
  }
}

// ---- Islamic card image (shows the actual Ayah / Hadith text, never the bot picture) ----
let fontConfReady = false;
function setupFonts() {
  if (fontConfReady) return;
  fontConfReady = true;
  try {
    const dir = path.join(__dirname, "../assets/fonts");
    const conf = path.join(os.tmpdir(), "marco-fonts.conf");
    fs.writeFileSync(conf, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${dir}</dir><dir>/usr/share/fonts</dir><cachedir>${os.tmpdir()}/marco-fc-cache</cachedir></fontconfig>`);
    if (!process.env.FONTCONFIG_FILE) process.env.FONTCONFIG_FILE = conf;
  } catch (_) {}
}

const xmlEsc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function wrapLines(text, maxChars) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > maxChars && cur) { lines.push(cur); cur = w; }
    else cur = (cur + " " + w).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Builds a 720x720 green/gold Islamic card PNG from real text. */
async function islamicCard({ title = "", arabic = "", footer = "MARCO X WAQAR MD" } = {}) {
  setupFonts();
  const sharp = require("sharp");
  const font = "'Noto Naskh Arabic','Amiri','DejaVu Sans',sans-serif";
  const body = String(arabic || "").trim();
  const size = body.length > 400 ? 26 : body.length > 220 ? 32 : body.length > 100 ? 38 : 46;
  const perLine = Math.floor(560 / (size * 0.52));
  let lines = wrapLines(body, perLine);
  const maxLines = Math.floor(430 / (size * 1.75));
  if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] += " ...."; }
  const lh = size * 1.75;
  const startY = 360 - ((lines.length - 1) * lh) / 2 + 20;
  const text = lines.map((l, i) => `<text x="360" y="${startY + i * lh}" font-size="${size}" fill="#fff8dc" text-anchor="middle" direction="rtl" font-family="${font}">${xmlEsc(l)}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="720" viewBox="0 0 720 720">
  <defs><radialGradient id="g" cx="50%" cy="40%" r="75%"><stop offset="0" stop-color="#0f6b3f"/><stop offset="1" stop-color="#04301c"/></radialGradient></defs>
  <rect width="720" height="720" fill="url(#g)"/>
  <rect x="22" y="22" width="676" height="676" rx="18" fill="none" stroke="#d4af37" stroke-width="4"/>
  <rect x="36" y="36" width="648" height="648" rx="12" fill="none" stroke="#d4af37" stroke-width="1.5" opacity="0.7"/>
  <text x="360" y="105" font-size="30" fill="#d4af37" text-anchor="middle" direction="rtl" font-family="${font}">${xmlEsc(title)}</text>
  <line x1="170" y1="130" x2="550" y2="130" stroke="#d4af37" stroke-width="2"/>
  <text x="360" y="150" font-size="26" fill="#d4af37" text-anchor="middle" font-family="${font}">۞</text>
  ${text}
  <text x="360" y="672" font-size="18" fill="#d4af37" text-anchor="middle" font-family="${font}">${xmlEsc(footer)}</text>
</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

async function joinAudio(bufs) {
  const list = bufs.filter((b) => b && b.length);
  if (!list.length) throw new Error("No audio buffers to join");
  if (list.length === 1) return list[0];
  const d = tmpDir();
  try {
    const ins = [];
    list.forEach((b, i) => {
      const f = path.join(d, i + ".mp3");
      fs.writeFileSync(f, b);
      ins.push("-i", f);
    });
    const filter =
      list.map((_, i) => `[${i}:a]aresample=44100,aformat=channel_layouts=stereo[a${i}]`).join(";") +
      ";" +
      list.map((_, i) => `[a${i}]`).join("") +
      `concat=n=${list.length}:v=0:a=1[out]`;
    const out = path.join(d, "out.mp3");
    await ff([...ins, "-filter_complex", filter, "-map", "[out]", "-c:a", "libmp3lame", "-b:a", "128k", out]);
    return fs.readFileSync(out);
  } finally {
    clean(d);
  }
}

const VIDEO_OUT = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"];

/** Convert a remote GIF/video to MP4 without replacing its original soundtrack. */
async function gifToVideo(gifUrl, audioBuf) {
  const d = tmpDir();
  try {
    const g = path.join(d, "in.gif");
    const o = path.join(d, "o.mp4");
    fs.writeFileSync(g, await getBuffer(gifUrl));
    // stream_loop works for both GIF endpoints and MP4/video endpoints.
    const args = ["-stream_loop", "-1", "-i", g,
      "-vf", "scale=480:-2:flags=lanczos,fps=20,format=yuv420p",
      "-map", "0:v:0", "-map", "0:a?", "-t", "30", ...VIDEO_OUT, o];
    // Backward-compatible explicit audio is only used by callers that opt in.
    // Reaction commands intentionally omit it so no synthetic TTS is mixed in.
    if (audioBuf && Buffer.isBuffer(audioBuf)) {
      const a = path.join(d, "a.mp3");
      fs.writeFileSync(a, audioBuf);
      args.splice(4, 0, "-i", a);
      args.splice(args.indexOf("-map"), 0, "-map", "1:a");
    }
    await ff(args);
    return fs.readFileSync(o);
  } finally {
    clean(d);
  }
}

/** Still picture with a slow zoom + audio (supports Buffer OR remote https URL safely). */
async function imageToVideo(imgBuf, audioBuf, maxSeconds = 60) {
  const d = tmpDir();
  try {
    const i = path.join(d, "in.jpg");
    const a = path.join(d, "a.mp3");
    const o = path.join(d, "o.mp4");
    fs.writeFileSync(i, imgBuf);
    if (typeof audioBuf === "string") {
      // Download locally via axios because ffmpeg-static often lacks HTTPS/TLS support
      await downloadAudioSnippet(audioBuf, a, Math.max(1.5, maxSeconds / 30) * 1024 * 1024);
    } else {
      fs.writeFileSync(a, audioBuf);
    }
    await ff(
      [
        "-loop", "1", "-framerate", "15", "-i", i, "-i", a,
        "-filter_complex",
        "[0:v]scale=720:720:force_original_aspect_ratio=increase,crop=720:720,zoompan=z='min(zoom+0.0008,1.15)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=720x720:fps=15,format=yuv420p[v];[1:a]apad=pad_dur=1[aa]",
        "-map", "[v]", "-map", "[aa]", "-t", String(maxSeconds), "-shortest", ...VIDEO_OUT, o,
      ],
      240000,
    );
    return fs.readFileSync(o);
  } finally {
    clean(d);
  }
}

/** mp3 -> WhatsApp voice note (ogg/opus). Falls back to mp3. */
async function toVoiceNote(buf) {
  const d = tmpDir();
  try {
    const a = path.join(d, "a.mp3");
    const o = path.join(d, "o.ogg");
    fs.writeFileSync(a, buf);
    await ff(["-i", a, "-vn", "-c:a", "libopus", "-b:a", "64k", "-ac", "1", "-ar", "48000", o]);
    return { audio: fs.readFileSync(o), mimetype: "audio/ogg; codecs=opus", ptt: true };
  } catch (_) {
    return { audio: buf, mimetype: "audio/mpeg", ptt: false };
  } finally {
    clean(d);
  }
}

function senderOf(msg) {
  return msg.key.participant || msg.key.participantAlt || msg.key.remoteJid;
}

function ctxInfo(msg) {
  const m = msg.message || {};
  for (const k of Object.keys(m)) if (m[k] && typeof m[k] === "object" && m[k].contextInfo) return m[k].contextInfo;
  return {};
}

function targetOf(msg) {
  const c = ctxInfo(msg);
  if (Array.isArray(c.mentionedJid) && c.mentionedJid.length) return c.mentionedJid[0];
  if (c.participant) return c.participant;
  return null;
}

const tag = (jid) => "@" + String(jid || "").split("@")[0].split(":")[0];

module.exports = {
  ff,
  getBuffer,
  getJson,
  voice,
  urduVoice,
  arabicVoice,
  edgeTts,
  islamicCard,
  joinAudio,
  gifToVideo,
  imageToVideo,
  toVoiceNote,
  senderOf,
  targetOf,
  tag,
};
