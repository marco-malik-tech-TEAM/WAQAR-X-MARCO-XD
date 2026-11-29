"use strict";
/**
 * View-once helper used by .vv, .vv2, and .autovv
 *
 * - remember(msg, sock, opts): immediately caches & downloads incoming (and fromMe)
 *   view-once photos, videos, and voice notes while WhatsApp still allows it.
 * - extract(sock, msg): awaits any in-flight download, checks cached buffer, then falls
 *   back to original message / quoted message using downloadMediaMessage,
 *   downloadContentFromMessage, and updateMediaMessage re-upload.
 * - unwrapEphemeral(message): unwraps ephemeral, deviceSent, edited, and document wrappers.
 */
const baileys = require("@whiskeysockets/baileys");
const { downloadMediaMessage, downloadContentFromMessage } = baileys;

const LIMIT = 400;
const seen = new Map();       // msgId -> { key, message }
const buffers = new Map();    // msgId -> { type, buffer, caption, mimetype, ptt, seconds }
const inFlight = new Map();   // msgId -> Promise<rec|null>
let bufBytes = 0;
const MAX_BUF_TOTAL = 150 * 1024 * 1024;
const MAX_BUF_ONE = 45 * 1024 * 1024;

function unwrapEphemeral(m) {
  let guard = 0;
  while (m && guard++ < 8) {
    if (m.ephemeralMessage && m.ephemeralMessage.message) m = m.ephemeralMessage.message;
    else if (m.deviceSentMessage && m.deviceSentMessage.message) m = m.deviceSentMessage.message;
    else if (m.documentWithCaptionMessage && m.documentWithCaptionMessage.message) m = m.documentWithCaptionMessage.message;
    else if (m.editedMessage && m.editedMessage.message) m = m.editedMessage.message;
    else if (m.associatedChildMessage && m.associatedChildMessage.message) m = m.associatedChildMessage.message;
    else if (m.futureProofMessage && m.futureProofMessage.message) m = m.futureProofMessage.message;
    else if (m.groupStatusMessage && m.groupStatusMessage.message) m = m.groupStatusMessage.message;
    else if (m.groupStatusMessageV2 && m.groupStatusMessageV2.message) m = m.groupStatusMessageV2.message;
    else break;
  }
  return m;
}

function viewOnceInner(m) {
  m = unwrapEphemeral(m);
  if (!m) return null;
  const w = m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension || m.viewOnceMessageV2Lid || m.viewOnceMessageV3;
  if (!w && m.ptvMessage) return { videoMessage: m.ptvMessage };
  if (w && w.message) return unwrapEphemeral(w.message) || w.message;
  for (const k of ["imageMessage", "videoMessage", "audioMessage"]) {
    if (m[k] && m[k].viewOnce) return m;
  }
  return null;
}

function normalizeMediaKey(mk) {
  if (!mk) return null;
  if (Buffer.isBuffer(mk)) return mk.length ? mk : null;
  if (mk instanceof Uint8Array) return mk.length ? Buffer.from(mk) : null;
  if (typeof mk === "string" && mk.trim()) {
    try { const b = Buffer.from(mk, "base64"); return b.length ? b : null; } catch (_) { return null; }
  }
  if (typeof mk === "object") {
    const vals = Object.keys(mk).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b)).map((k) => mk[k]);
    if (vals.length) return Buffer.from(vals);
  }
  return null;
}

function pickMedia(m) {
  const inner = viewOnceInner(m) || unwrapEphemeral(m) || {};
  if (inner.imageMessage) return { type: "image", node: inner.imageMessage };
  if (inner.videoMessage) return { type: "video", node: inner.videoMessage };
  if (inner.audioMessage) return { type: "audio", node: inner.audioMessage };
  return null;
}

function putBuffer(k, v) {
  const prev = buffers.get(k);
  if (prev) {
    bufBytes -= prev.buffer.length;
    buffers.delete(k);
  }
  buffers.set(k, v);
  bufBytes += v.buffer.length;
  while ((buffers.size > 80 || bufBytes > MAX_BUF_TOTAL) && buffers.size) {
    const first = buffers.keys().next().value;
    bufBytes -= buffers.get(first).buffer.length;
    buffers.delete(first);
  }
}

function getRaw(id) {
  const item = id ? seen.get(id) : null;
  return item ? item.message : null;
}

function contextOf(msg) {
  const m = unwrapEphemeral(msg.message) || {};
  for (const k of Object.keys(m)) {
    if (m[k] && typeof m[k] === "object" && m[k].contextInfo) return m[k].contextInfo;
  }
  return null;
}

const silentPino = () => require("pino")({ level: "silent" });
const reupload = (sock) => ({ logger: silentPino(), reuploadRequest: sock.updateMediaMessage });

function nodeOf(message) {
  const pm = pickMedia(message);
  return pm ? pm.node : null;
}

function plainWrapper(wrapper) {
  const pm = pickMedia(wrapper.message);
  if (!pm) return wrapper;
  const cleanNode = Object.assign({}, pm.node);
  const mk = normalizeMediaKey(cleanNode.mediaKey);
  if (mk) cleanNode.mediaKey = mk;
  delete cleanNode.viewOnce;
  return { key: wrapper.key, message: { [pm.type + "Message"]: cleanNode }, type: pm.type };
}

async function streamDirect(node, type) {
  if (typeof downloadContentFromMessage !== "function") throw new Error("downloadContentFromMessage unavailable");
  const mediaType = type === "audio" ? (node.ptt ? "ptt" : "audio") : type;
  const tries = mediaType === "ptt" ? ["audio", "ptt"] : [mediaType];
  let lastErr;
  for (const mt of tries) {
    try {
      const stream = await downloadContentFromMessage(node, mt);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.length) return buf;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("direct stream returned empty buffer");
}

async function tryDownload(sock, wrapper) {
  let w = plainWrapper(wrapper);
  let node = nodeOf(w.message);
  const type = w.type || (pickMedia(w.message) || {}).type;
  if (!node || !type) throw new Error("No media found in this message");

  const mk = normalizeMediaKey(node.mediaKey);
  if (!mk) throw new Error("NO_MEDIA_KEY");
  node = Object.assign({}, node, { mediaKey: mk });
  w = { key: w.key, message: { [type + "Message"]: node } };

  const hasEndpoint = Boolean(node.url || node.directPath);
  if (hasEndpoint) {
    try {
      const buf = await downloadMediaMessage(w, "buffer", {}, reupload(sock));
      if (buf && buf.length) return buf;
    } catch (e) {
      // Try direct stream download before falling back to re-upload
      try {
        const buf2 = await streamDirect(node, type);
        if (buf2 && buf2.length) return buf2;
      } catch (_) {}
      if (!/directPath|media url|404|410|status code|not a media|empty/i.test(String(e && e.message))) throw e;
    }
  }

  if (typeof sock.updateMediaMessage !== "function") throw new Error("Media re-upload is not supported on this socket");
  const updated = await Promise.race([
    sock.updateMediaMessage(w),
    new Promise((_, rej) => setTimeout(() => rej(new Error("Media re-upload timed out")), 25000)),
  ]);
  const un = updated && updated.message ? nodeOf(updated.message) : null;
  if (un && (un.directPath || un.url)) {
    node = Object.assign({}, node, {
      directPath: un.directPath || node.directPath,
      url: un.url || node.url,
      mediaKey: normalizeMediaKey(un.mediaKey) || node.mediaKey,
    });
  } else if (!node.directPath && !node.url) {
    throw new Error("WhatsApp did not re-upload the view-once media");
  }
  w = { key: w.key, message: { [type + "Message"]: node } };
  try {
    const buf = await downloadMediaMessage(w, "buffer", {}, reupload(sock));
    if (buf && buf.length) return buf;
  } catch (_) {}
  return streamDirect(node, type);
}

/**
 * Called for every incoming (and synced) message.
 * Downloads view-once media immediately and caches it in memory so .vv always succeeds.
 * When autoSend is true (default) and autovv setting is ON, incoming view-once messages
 * are automatically opened and sent to the owner's "Message yourself" chat.
 */
function remember(msg, sock, { autoSend = true } = {}) {
  try {
    if (!msg || !msg.message || !msg.key || !msg.key.id) return;
    if (!viewOnceInner(msg.message)) return;
    const k = msg.key.id;
    seen.set(k, { key: msg.key, message: msg.message });
    while (seen.size > LIMIT) seen.delete(seen.keys().next().value);
    if (!sock || buffers.has(k) || inFlight.has(k)) return;

    const media = pickMedia(msg.message);
    if (!media) return;

    const task = (async () => {
      let buffer = null;
      let lastErr = "";
      for (let i = 0; i < 3 && !buffer; i++) {
        try {
          buffer = await tryDownload(sock, { key: msg.key, message: msg.message });
        } catch (e) {
          lastErr = e && e.message ? e.message : String(e);
          if (lastErr === "NO_MEDIA_KEY") break;
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
      if (!buffer || !buffer.length) {
        if (lastErr) console.error("[vv-auto] could not download:", lastErr);
        return null;
      }
      if (buffer.length > MAX_BUF_ONE) return null;
      const rec = {
        type: media.type,
        buffer,
        caption: media.node.caption || "",
        mimetype: media.node.mimetype,
        ptt: media.node.ptt,
        seconds: media.node.seconds,
      };
      putBuffer(k, rec);

      // Only auto-forward incoming view-once messages (never spam owner for their own sent view-once)
      if (!autoSend || msg.key.fromMe) return rec;
      let auto = true;
      try { auto = require("./settingsStore").get("autovv", true) !== false; } catch (_) {}
      if (!auto) return rec;
      const me = sock.user && sock.user.id ? baileys.jidNormalizedUser(sock.user.id) : null;
      if (!me) return rec;

      const from = String(msg.key.participantPn || msg.key.participantAlt || msg.key.participant || msg.key.remoteJidAlt || msg.key.remoteJid || "").split("@")[0].split(":")[0];
      const where = String(msg.key.remoteJid || "").endsWith("@g.us") ? "Group" : "Private Chat";
      const head =
        "👁️ *VIEW-ONCE OPENED*\n" +
        "👤 *From:* +" + from + "\n" +
        "📍 *Chat:* " + where +
        (rec.caption ? "\n\n" + rec.caption : "") +
        "\n\n> _MARCO X WAQAR MD_";
      try {
        if (rec.type === "audio") {
          await sock.sendMessage(me, { text: head });
          await sock.sendMessage(me, toPayload(rec, ""));
        } else {
          await sock.sendMessage(me, toPayload(rec, head));
        }
      } catch (e) {
        console.error("[vv-auto] send failed:", e && e.message);
      }
      return rec;
    })().finally(() => { inFlight.delete(k); });

    inFlight.set(k, task);
  } catch (_) {}
}

/**
 * Extract view-once media from a quoted message.
 * @returns {Promise<{ok:true,type,buffer,caption,mimetype,ptt,seconds}|{ok:false,reason:string,text:string}>}
 */
async function extract(sock, msg) {
  const ctx = contextOf(msg);
  if (!ctx || !ctx.quotedMessage) {
    return {
      ok: false,
      reason: "noquote",
      text: "❌ Please reply to a view-once photo, video, or voice note with *.vv*",
    };
  }

  const quoted = ctx.quotedMessage;
  const media = pickMedia(quoted);
  if (!media) {
    return {
      ok: false,
      reason: "notmedia",
      text: "⚠️ That message is not a photo, video, or voice note. Please reply to a *view-once* message.",
    };
  }

  const stanzaId = ctx.stanzaId || "";
  if (stanzaId && inFlight.has(stanzaId)) {
    try { await inFlight.get(stanzaId); } catch (_) {}
  }

  const buffered = stanzaId ? buffers.get(stanzaId) : null;
  if (buffered) return { ok: true, ...buffered };

  const chat = msg.key.remoteJid;
  const attempts = [];
  const cached = stanzaId ? seen.get(stanzaId) : null;
  if (cached) {
    const cm = pickMedia(cached.message);
    if (cm) {
      attempts.push({ label: "original", media: cm, wrapper: { key: cached.key, message: cached.message } });
      if (cm.type === media.type) {
        media.node = Object.assign({}, cm.node, media.node, {
          url: media.node.url || cm.node.url,
          directPath: media.node.directPath || cm.node.directPath,
          mediaKey: normalizeMediaKey(media.node.mediaKey) || normalizeMediaKey(cm.node.mediaKey),
        });
      }
    }
  }

  const meNum = sock.user && sock.user.id ? String(sock.user.id).split("@")[0].split(":")[0] : "";
  const partNum = ctx.participant ? String(ctx.participant).split("@")[0].split(":")[0] : "";
  const quotedFromMe = Boolean(meNum && partNum && meNum === partNum);

  attempts.push({
    label: "quoted",
    media,
    wrapper: {
      key: {
        remoteJid: chat,
        id: stanzaId || "x",
        fromMe: quotedFromMe,
        participant: ctx.participant,
      },
      message: { [media.type + "Message"]: media.node },
    },
  });

  let lastErr = "";
  for (const a of attempts) {
    try {
      const buffer = await tryDownload(sock, a.wrapper);
      if (buffer && buffer.length) {
        const rec = {
          type: a.media.type,
          buffer,
          caption: a.media.node.caption || "",
          mimetype: a.media.node.mimetype,
          ptt: a.media.node.ptt,
          seconds: a.media.node.seconds,
        };
        if (stanzaId && buffer.length <= MAX_BUF_ONE) putBuffer(stanzaId, rec);
        return { ok: true, ...rec };
      }
    } catch (e) {
      lastErr = e && e.message ? e.message : String(e);
    }
  }

  console.error("[vv] download failed:", lastErr);
  const noKey = lastErr === "NO_MEDIA_KEY";
  return {
    ok: false,
    reason: "download",
    text: noKey
      ? "❌ *Could not open this view-once media.*\n\n" +
        "WhatsApp did not deliver the media key to this linked session.\n" +
        "• If this bot was paired before this update, please *logout / unlink and re-pair once* so WhatsApp links it as an Android companion device.\n" +
        "• After re-pairing, every new view-once photo, video, and voice note will open cleanly with *.vv* and auto-save to *Message yourself*."
      : "❌ *Could not download this view-once media.*\n\n" +
        "The media may have already expired or been opened on the primary phone.\n" +
        "_" + lastErr.slice(0, 120) + "_",
  };
}

function toPayload(r, caption) {
  const cap = caption !== undefined ? caption : (r.caption || "");
  if (r.type === "image") return { image: r.buffer, caption: cap };
  if (r.type === "video") return { video: r.buffer, caption: cap };
  return {
    audio: r.buffer,
    mimetype: r.mimetype || "audio/ogg; codecs=opus",
    ptt: r.ptt !== false,
    ...(r.seconds ? { seconds: r.seconds } : {}),
  };
}

module.exports = { remember, extract, toPayload, unwrapEphemeral, getRaw, viewOnceInner };
