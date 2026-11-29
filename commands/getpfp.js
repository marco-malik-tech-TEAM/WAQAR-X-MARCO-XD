"use strict";
const axios = require("axios");
const { jidNormalizedUser } = require("@whiskeysockets/baileys");

const digits = (j) => String(j || "").split("@")[0].split(":")[0].replace(/\D/g, "");

/** Collect every possible JID of the target (phone-number JID first, then LID). */
function contextOf(msg) {
  const m = msg.message || {};
  for (const k of Object.keys(m)) if (m[k] && typeof m[k] === "object" && m[k].contextInfo) return m[k].contextInfo;
  return {};
}

/** Collect every possible JID of the target (phone-number JID first, then LID). */
async function candidates(sock, msg, args) {
  const chat = msg.key.remoteJid;
  const k = msg.key;
  const ctx = contextOf(msg);
  const list = [];
  const raw = (args.join(" ") || "").replace(/[^0-9]/g, "");
  if (raw.length >= 7) list.push(raw + "@s.whatsapp.net");
  if (ctx.mentionedJid && ctx.mentionedJid[0]) list.push(ctx.mentionedJid[0]);
  if (ctx.quotedMessage && (ctx.participantPn || ctx.participantAlt || ctx.participant)) {
    list.push(ctx.participantPn, ctx.participantAlt, ctx.participant);
  } else if (ctx.quotedMessage && !chat.endsWith("@g.us")) {
    list.push(k.remoteJidAlt, chat);
  }
  const me = sock.user && sock.user.id ? jidNormalizedUser(sock.user.id) : null;
  const meLid = sock.user && sock.user.lid ? jidNormalizedUser(sock.user.lid) : null;
  if (!list.filter(Boolean).length) {
    if (chat.endsWith("@g.us")) {
      if (k.fromMe) list.push(me, meLid);
      else list.push(k.participantPn, k.participantAlt, k.participant);
    } else if (k.fromMe) {
      list.push(k.remoteJidAlt, chat);
    } else {
      list.push(k.remoteJidAlt, k.senderPn, chat);
    }
  }
  const out = [];
  for (const j of list.filter(Boolean)) {
    let n;
    try { n = jidNormalizedUser(j); } catch (_) { continue; }
    if (!n) continue;
    // a LID (hidden number) -> also try the real phone number JID
    if (n.endsWith("@lid")) {
      try {
        const lm = sock.signalRepository && sock.signalRepository.lidMapping;
        const pn = lm && lm.getPNForLID ? await lm.getPNForLID(n) : null;
        if (pn) out.push(jidNormalizedUser(pn));
      } catch (_) {}
    }
    out.push(n);
  }
  return [...new Set(out)];
}

async function fetchPicture(sock, jid) {
  for (const type of ["image", "preview"]) {
    try {
      const url = await sock.profilePictureUrl(jid, type, 15000);
      if (url) return url;
    } catch (_) {}
  }
  return null;
}

module.exports = {
  name: "getpfp",
  aliases: ["pp", "dp", "profilepic"],
  description: "Get a profile picture. Usage: .pp (yourself/the sender) | .pp 923001234567 | .pp @user | reply to a message with .pp",
  async execute(sock, msg, args = []) {
    const chat = msg.key.remoteJid;
    try {
      try { await sock.sendMessage(chat, { react: { text: "⏳", key: msg.key } }); } catch (_) {}
      const jids = await candidates(sock, msg, args);
      let url = null, used = null;
      for (const j of jids) {
        url = await fetchPicture(sock, j);
        if (url) { used = j; break; }
      }
      if (!url) {
        return sock.sendMessage(chat, { text: "❌ No profile picture found.\nThe user has no photo, or hides it from everyone." }, { quoted: msg });
      }
      const shown = used && used.endsWith("@s.whatsapp.net") ? used : null;
      const caption = "🖼 *Profile picture*" + (shown ? " of @" + digits(shown) : "") + "\n\n> _MARCO X WAQAR MD_";
      let img;
      try {
        const r = await axios.get(url, { responseType: "arraybuffer", timeout: 20000, headers: { "User-Agent": "Mozilla/5.0" } });
        img = Buffer.from(r.data);
      } catch (_) { img = { url }; }
      await sock.sendMessage(chat, { image: img, caption, mentions: shown ? [shown] : [] }, { quoted: msg });
      try { await sock.sendMessage(chat, { react: { text: "✅", key: msg.key } }); } catch (_) {}
    } catch (e) {
      console.error("[pp]", e && e.message);
      try { await sock.sendMessage(chat, { text: "❌ Could not get the profile picture: " + (e && e.message) }, { quoted: msg }); } catch (_) {}
    }
  },
};
