"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { downloadMediaMessage } = require("@whiskeysockets/baileys");
const { unwrapEphemeral } = require("../utils/viewOnce");

function ffmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try { const p = require("ffmpeg-static"); if (p && fs.existsSync(p)) return p; } catch (_) {}
  return "ffmpeg";
}

module.exports = {
  name: "cut",
  description: "Cut a segment from audio or video. Usage: .cut <start> <duration> (reply to media)",
  async execute(sock, msg, args = []) {
    const jid = msg.key.remoteJid;
    const body = unwrapEphemeral(msg.message) || {};
    const ctx = (body.extendedTextMessage && body.extendedTextMessage.contextInfo) || null;
    const quoted = ctx && ctx.quotedMessage ? unwrapEphemeral(ctx.quotedMessage) : null;
    if (!quoted) {
      return sock.sendMessage(jid, { text: "❌ Reply to an audio or video message with `.cut <start> <duration>`\nExample: `.cut 00:00:10 15`" }, { quoted: msg });
    }
    const start = String(args[0] || "").trim();
    const duration = String(args[1] || "").trim();
    if (!start || !duration || !/^[\d:.]+$/.test(start) || !/^[\d:.]+$/.test(duration)) {
      return sock.sendMessage(jid, { text: "❌ Usage: `.cut <start> <duration>`\nExample: `.cut 00:00:10 15`" }, { quoted: msg });
    }
    const kind = quoted.videoMessage ? "video" : quoted.audioMessage ? "audio" : null;
    if (!kind) {
      return sock.sendMessage(jid, { text: "❌ Please reply to an audio or video message." }, { quoted: msg });
    }
    await sock.sendMessage(jid, { text: "✂️ Cutting media..." }, { quoted: msg });
    const ext = kind === "video" ? "mp4" : "mp3";
    const inFile = path.join(os.tmpdir(), "cut_in_" + Date.now() + "." + ext);
    const outFile = path.join(os.tmpdir(), "cut_out_" + Date.now() + "." + ext);
    try {
      const buf = await downloadMediaMessage(
        {
          message: quoted,
          key: { remoteJid: jid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
        },
        "buffer",
        {},
        { logger: require("pino")({ level: "silent" }), reuploadRequest: sock.updateMediaMessage },
      );
      fs.writeFileSync(inFile, buf);
      execFileSync(ffmpegBin(), ["-y", "-i", inFile, "-ss", start, "-t", duration, "-c", "copy", outFile], { timeout: 120000 });
      const outBuf = fs.readFileSync(outFile);
      await sock.sendMessage(
        jid,
        { [kind]: outBuf, mimetype: kind === "video" ? "video/mp4" : "audio/mpeg", caption: `✂️ Cut: ${start} for ${duration}s` },
        { quoted: msg },
      );
    } catch (e) {
      await sock.sendMessage(jid, { text: "❌ Cut failed: " + (e && e.message) }, { quoted: msg });
    } finally {
      for (const f of [inFile, outFile]) { try { fs.unlinkSync(f); } catch (_) {} }
    }
  },
};
