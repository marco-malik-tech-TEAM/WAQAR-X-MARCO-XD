"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { downloadMediaMessage } = require("@whiskeysockets/baileys");
const execFileAsync = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH || require("ffmpeg-static") || "ffmpeg";

function quotedMedia(msg) {
  const content = msg && msg.message;
  const ctx = content && content.extendedTextMessage && content.extendedTextMessage.contextInfo;
  const quoted = ctx && ctx.quotedMessage;
  if (!quoted) return null;
  if (quoted.videoMessage) return { message: quoted, type: "video", ctx };
  if (quoted.audioMessage) return { message: quoted, type: "audio", ctx };
  return null;
}

module.exports = {
  name: "audiosticker",
  aliases: ["asticker", "soundsticker", "audiostick"],
  category: "media",
  description: "Reply to a video with .audiosticker: you get an animated sticker AND the video's own sound as a voice note.",
  async execute(sock, msg) {
    const jid = msg.key.remoteJid;
    const media = quotedMedia(msg);
    if (!media) {
      return sock.sendMessage(jid, {
        text: "❌ Reply to a video with .audiosticker\n\nYou will get an animated sticker plus the original sound as a voice note.",
      }, { quoted: msg });
    }
    const stamp = Date.now();
    const input = path.join(os.tmpdir(), `marco-audiosticker-${stamp}.input`);
    const output = path.join(os.tmpdir(), `marco-audiosticker-${stamp}.ogg`);
    const clip = path.join(os.tmpdir(), `marco-audiosticker-${stamp}.mp4`);
    try {
      await sock.sendMessage(jid, { react: { text: "🎧", key: msg.key } });
      const key = {
        remoteJid: jid,
        id: media.ctx.stanzaId,
        participant: media.ctx.participant,
        fromMe: false,
      };
      const buf = await downloadMediaMessage(
        { key, message: media.message },
        "buffer",
        {},
        { logger: require("pino")({ level: "silent" }), reuploadRequest: sock.updateMediaMessage },
      );
      fs.writeFileSync(input, buf);
      if (media.type === "audio") {
        await execFileAsync(ffmpeg, ["-y", "-i", input, "-vn", "-c:a", "libopus", "-b:a", "96k", output]);
      } else {
        await execFileAsync(ffmpeg, ["-y", "-i", input, "-vn", "-c:a", "libopus", "-b:a", "96k", "-application", "voip", output]);
      }
      // 1) animated sticker (WhatsApp stickers cannot carry sound themselves)
      if (media.type === "video") {
        try {
          const { Sticker, StickerTypes } = require("wa-sticker-formatter");
          await execFileAsync(ffmpeg, ["-y", "-i", input, "-t", "10", "-an",
            "-vf", "scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0",
            "-c:v", "libx264", "-crf", "28", "-preset", "ultrafast", "-pix_fmt", "yuv420p", clip]);
          const st = new Sticker(fs.readFileSync(clip), {
            pack: msg.pushName || "Audio Sticker",
            author: "MARCO X WAQAR MD",
            type: StickerTypes.FULL,
            quality: 40,
          });
          await sock.sendMessage(jid, await st.toMessage(), { quoted: msg });
        } catch (se) {
          console.error("[audiosticker] sticker failed:", se && se.message);
        }
      }
      // 2) the original sound right below it
      await sock.sendMessage(jid, {
        audio: fs.readFileSync(output),
        mimetype: "audio/ogg; codecs=opus",
        ptt: true,
      }, { quoted: msg });
      await sock.sendMessage(jid, { react: { text: "✅", key: msg.key } });
    } catch (e) {
      console.error("[audiosticker]", e && e.message);
      await sock.sendMessage(jid, { text: "❌ Could not extract the original audio: " + String(e && e.message || "unknown error").slice(0, 180) }, { quoted: msg });
    } finally {
      for (const f of [input, output, clip]) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
      }
    }
  },
};
