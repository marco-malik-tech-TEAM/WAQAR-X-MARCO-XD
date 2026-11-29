"use strict";
/**
 * REACTION commands — sends an anime reaction VIDEO with the source media audio.
 * Usage: .hug @user  (or reply to someone with .hug)
 */
const kit = require("../utils/videoKit");

// name: [gif type, caption line ("{a}" = sender, "{b}" = target), emoji, aliases]
const R = {
  hug:         ["hug", "{a} gave {b} a warm hug", "🤗", ["jhappi"]],
  love:        ["cuddle", "{a} says, {b}, I love you so much", "❤️", ["pyar", "ishq"]],
  kiss:        ["kiss", "{a} gave {b} a sweet kiss", "😘", ["chumma"]],
  cuddle:      ["cuddle", "{a} and {b} are cuddling together", "🥰", []],
  pat:         ["pat", "{a} gently patted {b} on the head", "🫶", ["shabash"]],
  slap:        ["slap", "{a} slapped {b} really hard", "👋", ["thappar"]],
  poke:        ["poke", "{a} poked {b}, hey wake up", "👉", []],
  wave:        ["wave", "{a} waved hello to {b}", "👋", ["salam", "hello"]],
  smile:       ["smile", "{a} is smiling warmly at {b}", "😊", ["muskan"]],
  cry:         ["cry", "{a} is crying, someone cheer them up", "😭", ["rona"]],
  dance:       ["dance", "{a} is dancing happily", "💃", ["nach"]],
  happy:       ["happy", "{a} is super happy today", "😁", ["khush"]],
  highfive:    ["highfive", "{a} and {b} shared an epic high five", "🙌", ["hifive"]],
  blush:       ["blush", "{a} is blushing so hard", "☺️", ["sharma"]],
  laugh:       ["laugh", "{a} can't stop laughing", "😂", ["hansi"]],
  wink:        ["wink", "{a} winked at {b}", "😉", []],
  bite:        ["bite", "{a} playfully bit {b}", "😬", []],
  punch:       ["punch", "{a} threw a huge punch at {b}", "👊", ["mukka"]],
  handhold:    ["handhold", "{a} held {b}'s hand", "🤝", ["haath"]],
  feed:        ["feed", "{a} is feeding {b} something tasty", "🍰", ["khilao"]],
  tickle:      ["tickle", "{a} is tickling {b}", "🤣", ["gudgudi"]],
  sleep:       ["sleep", "{a} is going to sleep now, good night", "😴", ["goodnight", "gn"]],
  bored:       ["bored", "{a} is feeling really bored", "🥱", []],
  think:       ["think", "{a} is deep in thought", "🤔", ["socho"]],
  thumbsup:    ["thumbsup", "{a} gave {b} a big thumbs up", "👍", ["zabardast"]],
  facepalm:    ["facepalm", "{a} just facepalmed", "🤦", []],
  shrug:       ["shrug", "{a} says, who knows", "🤷", []],
  stare:       ["stare", "{a} is staring right at {b}", "👀", ["ghoor"]],
  pout:        ["pout", "{a} is pouting at {b}", "😤", ["naraz"]],
  smug:        ["smug", "{a} is looking very smug", "😏", []],
  yeet:        ["yeet", "{a} yeeted {b} across the room", "🚀", []],
  nod:         ["nod", "{a} nodded in agreement", "🙂", ["haan"]],
  nope:        ["nope", "{a} said a big nope", "🙅", ["nahi"]],
  baka:        ["baka", "{a} says, {b} you are so silly", "😜", ["pagal"]],
  peck:        ["peck", "{a} gave {b} a quick peck on the cheek", "💋", []],
  salute:      ["salute", "{a} saluted {b} with respect", "🫡", []],
  yawn:        ["yawn", "{a} is yawning sleepily", "🥱", []],
  gift:        ["happy", "{a} gave {b} a wonderful gift, congratulations", "🎁", ["tohfa", "gifting"]],
  khushamdeed: ["wave", "{a} warmly welcomes {b}", "🌸", ["swagat"]],
  sorry:       ["pat", "{a} is apologizing to {b}, please forgive them", "🙏", ["maafi"]],
  thanks:      ["thumbsup", "{a} sincerely thanks {b}", "💐", ["shukriya"]],
  birthday:    ["dance", "Happy Birthday {b}! Wishing you a long and joyful life", "🎂", ["hbd", "salgirah"]],
};

async function gifUrl(type) {
  const tries = [
    async () => (await kit.getJson("https://nekos.best/api/v2/" + type)).results[0].url,
    async () => (await kit.getJson("https://api.otakugifs.xyz/gif?reaction=" + type)).url,
    async () => (await kit.getJson("https://nekos.life/api/v2/img/" + type)).url,
    async () => (await kit.getJson("https://nekos.best/api/v2/hug")).results[0].url,
  ];
  for (const t of tries) {
    try { const u = await t(); if (u) return u; } catch (_) {}
  }
  throw new Error("Could not fetch reaction GIF");
}

module.exports = Object.entries(R).map(([name, [type, line, emoji, aliases]]) => ({
  name,
  aliases,
  category: "REACTIONS",
  description: `Reaction video with the source audio: .${name} @user`,
  async execute(sock, msg) {
    const jid = msg.key.remoteJid;
    try {
      try { await sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }); } catch (_) {}
      const me = kit.senderOf(msg);
      const target = kit.targetOf(msg);
      const aName = (msg.pushName || "Friend").trim();
      const capLine = line.replace("{a}", kit.tag(me)).replace("{b}", target ? kit.tag(target) : "everyone");
      // Do not generate or overlay TTS: it replaces the video's own soundtrack.
      // gifToVideo maps the source audio stream when the endpoint returns a video.
      const url = await gifUrl(type);
      const video = await kit.gifToVideo(url);
      const mentions = [me, target].filter(Boolean);
      await sock.sendMessage(
        jid,
        {
          video,
          caption: `${emoji} *${name.toUpperCase()}* ${emoji}\n\n${capLine}\n\n> _MARCO X WAQAR MD_`,
          mentions,
          mimetype: "video/mp4",
        },
        { quoted: msg },
      );
    } catch (e) {
      console.error("[" + name + "]", e && e.message);
      try { await sock.sendMessage(jid, { text: "❌ Could not create the reaction video. Please try again." }, { quoted: msg }); } catch (_) {}
    }
  },
}));
module.exports.LIST = Object.keys(R);
