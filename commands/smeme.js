"use strict";
const sharp = require("sharp");
const { downloadMediaMessage } = require("@whiskeysockets/baileys");
const { Sticker, StickerTypes } = require("wa-sticker-formatter");
const { unwrapEphemeral } = require("../utils/viewOnce");

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildMemeSvg(width, height, topText, bottomText) {
  const fontSize = Math.max(26, Math.min(48, Math.round(width / 11)));
  const stroke = Math.max(3, Math.round(fontSize / 9));
  const lines = [];
  if (topText) {
    lines.push(
      `<text x="50%" y="${fontSize + 14}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="900" font-size="${fontSize}" fill="#FFFFFF" stroke="#000000" stroke-width="${stroke}" paint-order="stroke">${escapeXml(topText.toUpperCase())}</text>`,
    );
  }
  if (bottomText) {
    lines.push(
      `<text x="50%" y="${height - 18}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="900" font-size="${fontSize}" fill="#FFFFFF" stroke="#000000" stroke-width="${stroke}" paint-order="stroke">${escapeXml(bottomText.toUpperCase())}</text>`,
    );
  }
  return Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${lines.join("")}</svg>`);
}

module.exports = {
  name: "smeme",
  description: "Make a meme sticker. Usage: reply to an image with .smeme top text|bottom text",
  async execute(sock, msg, args = []) {
    const jid = msg.key.remoteJid;
    const body = unwrapEphemeral(msg.message) || {};
    const ctx = (body.extendedTextMessage && body.extendedTextMessage.contextInfo) || null;
    const quoted = ctx && ctx.quotedMessage ? unwrapEphemeral(ctx.quotedMessage) : null;
    if (!quoted || !quoted.imageMessage) {
      return sock.sendMessage(jid, { text: "❌ Reply to an image with `.smeme top text|bottom text`" }, { quoted: msg });
    }
    const raw = args.join(" ");
    const [topText, bottomText] = raw.split("|").map((s) => (s || "").trim());
    if (!topText && !bottomText) {
      return sock.sendMessage(jid, { text: "❌ Usage: `.smeme top text|bottom text`" }, { quoted: msg });
    }
    try {
      const imgBuf = await downloadMediaMessage(
        {
          message: quoted,
          key: { remoteJid: jid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
        },
        "buffer",
        {},
        { logger: require("pino")({ level: "silent" }), reuploadRequest: sock.updateMediaMessage },
      );
      const resized = await sharp(imgBuf).resize(512, 512, { fit: "inside", withoutEnlargement: false }).png().toBuffer();
      const meta = await sharp(resized).metadata();
      const svg = buildMemeSvg(meta.width || 512, meta.height || 512, topText, bottomText);
      const composited = await sharp(resized).composite([{ input: svg, top: 0, left: 0 }]).png().toBuffer();
      const sticker = new Sticker(composited, {
        pack: "MARCO X WAQAR MD",
        author: "MARCO X WAQAR MD",
        type: StickerTypes.FULL,
        quality: 75,
      });
      await sock.sendMessage(jid, { sticker: await sticker.toBuffer() }, { quoted: msg });
    } catch (e) {
      await sock.sendMessage(jid, { text: "❌ Could not create meme sticker: " + (e && e.message) }, { quoted: msg });
    }
  },
};
