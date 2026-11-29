"use strict";
const { jidNormalizedUser } = require("@whiskeysockets/baileys");
const { isOwner } = require("../utils/isOwner");
const viewOnce = require("../utils/viewOnce");

module.exports = {
  name: "vv2",
  aliases: ["mmh", "uhm"],
  noprefix: ["😂", "😍", "🌚", "🌝", "😊", "😉", "🙄", "😅", "🫠", "🙂", "🥰", "😘", "🤩", "😙", "🤢", "🤔", "🫣"],
  description: "Open a quoted view-once message and DM it privately to the owner (owner-only)",
  async execute(sock, msg) {
    if (!isOwner(msg)) return;
    const me = sock.user && sock.user.id ? jidNormalizedUser(sock.user.id) : null;
    if (!me) return;
    try {
      const r = await viewOnce.extract(sock, msg);
      // Emoji replies are no-prefix triggers: stay silent when the quoted message is not view-once
      if (!r.ok) {
        if (r.reason === "download") await sock.sendMessage(me, { text: r.text });
        return;
      }
      const cap = "👁️ *VIEW-ONCE OPENED*" + (r.caption ? "\n\n" + r.caption : "") + "\n\n> _MARCO X WAQAR MD_";
      if (r.type === "audio") {
        await sock.sendMessage(me, { text: cap });
        await sock.sendMessage(me, viewOnce.toPayload(r, ""));
      } else {
        await sock.sendMessage(me, viewOnce.toPayload(r, cap), { quoted: msg });
      }
    } catch (e) {
      console.error("[vv2]", e && e.message);
    }
  },
};
