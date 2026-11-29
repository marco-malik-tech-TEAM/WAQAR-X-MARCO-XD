"use strict";
const settingsStore = require("../utils/settingsStore");
const { isOwner } = require("../utils/isOwner");

module.exports = {
  name: "autovv",
  aliases: ["autoviewonce"],
  description: "Automatically open incoming view-once media and send it to your chat. Usage: .autovv on | off",
  async execute(sock, msg, args = []) {
    const jid = msg.key.remoteJid;
    if (!isOwner(msg)) {
      return sock.sendMessage(jid, { text: "❌ Owner-only command." }, { quoted: msg });
    }
    const arg = String(args[0] || "").toLowerCase();
    if (arg === "on" || arg === "off") {
      const enabled = arg === "on";
      settingsStore.set("autovv", enabled);
      return sock.sendMessage(
        jid,
        {
          text:
            "👁️ *Auto View-Once:* " +
            (enabled
              ? "ENABLED ✅\nEvery new incoming view-once photo, video, or voice note will open automatically in *Message yourself*."
              : "DISABLED ❌\nUse *.vv* or *.vv2* to open view-once messages manually."),
        },
        { quoted: msg },
      );
    }
    const current = settingsStore.get("autovv", true) !== false;
    return sock.sendMessage(
      jid,
      {
        text:
          "👁️ *Auto View-Once:* " +
          (current ? "ENABLED ✅" : "DISABLED ❌") +
          "\n\nUsage:\n• `.autovv on` — auto-open all new view-once media\n• `.autovv off` — manual only (`.vv` / `.vv2`)",
      },
      { quoted: msg },
    );
  },
};
