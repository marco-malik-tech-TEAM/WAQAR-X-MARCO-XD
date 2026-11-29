"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { downloadMediaMessage } = require("@whiskeysockets/baileys");
const { unwrapEphemeral } = require("../utils/viewOnce");

const queues = new Map();

function ffmpegBin() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try { const p = require("ffmpeg-static"); if (p && fs.existsSync(p)) return p; } catch (_) {}
  return "ffmpeg";
}

module.exports = {
  name: "merge",
  description: "Merge queued videos. Usage: reply to videos with .merge, then send .merge done",
  queues,
  async execute(sock, msg, args = []) {
    const jid = msg.key.remoteJid;
    const sub = String(args[0] || "").toLowerCase();

    if (sub === "cancel") {
      const list = queues.get(jid) || [];
      list.forEach((f) => { try { fs.unlinkSync(f); } catch (_) {} });
      queues.delete(jid);
      return sock.sendMessage(jid, { text: "🗑️ Merge queue cleared." }, { quoted: msg });
    }

    if (sub === "done") {
      const list = queues.get(jid) || [];
      if (list.length < 2) {
        return sock.sendMessage(jid, { text: "❌ Add at least 2 videos first by replying to each with `.merge`" }, { quoted: msg });
      }
      await sock.sendMessage(jid, { text: `🔗 Merging ${list.length} videos...` }, { quoted: msg });
      const listFile = path.join(os.tmpdir(), "merge_list_" + Date.now() + ".txt");
      const outFile = path.join(os.tmpdir(), "merge_out_" + Date.now() + ".mp4");
      try {
        fs.writeFileSync(listFile, list.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
        execFileSync(ffmpegBin(), ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", outFile], { timeout: 180000 });
        await sock.sendMessage(jid, { video: fs.readFileSync(outFile), mimetype: "video/mp4", caption: "✅ Merged video" }, { quoted: msg });
      } catch (e) {
        await sock.sendMessage(jid, { text: "❌ Merge failed: " + (e && e.message) }, { quoted: msg });
      } finally {
        list.forEach((f) => { try { fs.unlinkSync(f); } catch (_) {} });
        for (const f of [listFile, outFile]) { try { fs.unlinkSync(f); } catch (_) {} }
        queues.delete(jid);
      }
      return;
    }

    const body = unwrapEphemeral(msg.message) || {};
    const ctx = (body.extendedTextMessage && body.extendedTextMessage.contextInfo) || null;
    const quoted = ctx && ctx.quotedMessage ? unwrapEphemeral(ctx.quotedMessage) : null;
    if (!quoted || !quoted.videoMessage) {
      return sock.sendMessage(
        jid,
        { text: "❌ Reply to a video with `.merge` to add it to the queue.\nWhen you have 2+ videos queued, run `.merge done`.\nUse `.merge cancel` to clear the queue." },
        { quoted: msg },
      );
    }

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
      const tmp = path.join(os.tmpdir(), "merge_" + Date.now() + "_" + Math.random().toString(36).slice(2) + ".mp4");
      fs.writeFileSync(tmp, buf);
      const list = queues.get(jid) || [];
      list.push(tmp);
      queues.set(jid, list);
      await sock.sendMessage(
        jid,
        { text: `✅ Added to merge queue (${list.length} video${list.length > 1 ? "s" : ""}).\nReply to more videos, then send \`.merge done\`` },
        { quoted: msg },
      );
    } catch (e) {
      await sock.sendMessage(jid, { text: "❌ Could not add video: " + (e && e.message) }, { quoted: msg });
    }
  },
};
