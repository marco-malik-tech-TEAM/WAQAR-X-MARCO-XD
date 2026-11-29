"use strict";
/**
 * ISLAMIC commands — clean English interface with authentic Arabic recitations & real Azan audio.
 * .azan [makkah|madinah|aqsa|mishary] | .namaz [city] | .quran [surah:ayah] | .surah [1-114]
 * .ayatulkursi | .hadees [book] [number] | .durood | .kalma [1-6] | .dua [1-8]
 * .hijri | .asmaulhusna [1-99] | .islamicquote | .tasbeeh | .jumma | .ramzan [city]
 */
const fs = require("fs");
const path = require("path");
const kit = require("../utils/videoKit");

const FOOT = "\n\n> _🕌 MARCO X WAQAR MD_";
const rnd = (n) => 1 + Math.floor(Math.random() * n);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const SURAH_AYAHS = [7,286,200,176,120,165,206,75,129,109,123,111,43,52,99,128,111,110,98,135,112,78,118,64,77,227,93,88,69,60,34,30,73,54,45,83,182,88,75,85,54,53,89,59,37,35,38,29,18,45,60,49,62,55,78,96,29,22,24,13,14,11,11,18,12,12,30,52,52,44,28,28,20,56,40,31,50,40,46,42,29,19,36,25,22,17,19,26,30,20,15,21,11,8,8,19,5,8,8,11,11,8,3,9,5,4,7,3,6,3,5,4,5,6];

/** Sends text + video (optional) + voice note / full audio. */
async function deliver(sock, msg, text, audio, { voiceAudio, maxVideoSec = 60, sendVideo = true, card } = {}) {
  const jid = msg.key.remoteJid;
  let img = null;
  if (sendVideo) {
    try {
      // The picture is built from the real Ayah / Hadith / Dua text, never the bot image.
      img = await kit.islamicCard(card || { title: String(text).split("\n")[0].replace(/[*_]/g, ""), arabic: "" });
    } catch (e) {
      console.error("[islamic] card failed:", e.message);
    }
  }
  let sentVideo = false;
  if (img && audio) {
    try {
      const vid = await kit.imageToVideo(img, audio, maxVideoSec);
      await sock.sendMessage(jid, { video: vid, caption: text + FOOT, mimetype: "video/mp4" }, { quoted: msg });
      sentVideo = true;
    } catch (e) {
      console.error("[islamic] video failed:", e.message);
    }
  }
  if (!sentVideo) {
    await sock.sendMessage(jid, { text: text + FOOT }, { quoted: msg });
  }
  try {
    const vb = voiceAudio || (Buffer.isBuffer(audio) ? audio : null);
    if (vb) {
      await sock.sendMessage(jid, await kit.toVoiceNote(vb), { quoted: msg });
    } else if (typeof audio === "string") {
      try {
        const fullBuf = await kit.getBuffer(audio, 60000, 60 * 1024 * 1024);
        await sock.sendMessage(jid, { audio: fullBuf, mimetype: "audio/mpeg", ptt: false }, { quoted: msg });
      } catch (_) {
        await sock.sendMessage(jid, { audio: { url: audio }, mimetype: "audio/mpeg" }, { quoted: msg });
      }
    }
  } catch (e) {
    console.error("[islamic] voice failed:", e.message);
  }
}

function wrap(name, aliases, description, fn) {
  return {
    name,
    aliases,
    description,
    category: "ISLAMIC",
    async execute(sock, msg, args) {
      const jid = msg.key.remoteJid;
      try {
        try { await sock.sendMessage(jid, { react: { text: "🕋", key: msg.key } }); } catch (_) {}
        await fn(sock, msg, args || []);
        try { await sock.sendMessage(jid, { react: { text: "✅", key: msg.key } }); } catch (_) {}
      } catch (e) {
        console.error("[" + name + "]", e && e.message);
        try { await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }); } catch (_) {}
        await sock.sendMessage(
          jid,
          { text: "❌ Sorry, this Islamic command could not complete right now. Please try again shortly.\n_" + String(e && e.message).slice(0, 120) + "_" },
          { quoted: msg },
        );
      }
    },
  };
}

// Authentic real Azan (Adhan) MP3 sources with multi-CDN fallback
const AZAN_STYLES = {
  makkah: {
    title: "Makkah Al-Mukarramah (Masjid Al-Haram)",
    urls: [
      "https://www.islamcan.com/audio/adhan/azan1.mp3",
      "https://cdn.aladhan.com/audio/adhans/a1.mp3",
    ],
  },
  madinah: {
    title: "Madinah Al-Munawwarah (Masjid An-Nabawi)",
    urls: [
      "https://www.islamcan.com/audio/adhan/azan2.mp3",
      "https://cdn.aladhan.com/audio/adhans/a2.mp3",
    ],
  },
  aqsa: {
    title: "Masjid Al-Aqsa",
    urls: [
      "https://www.islamcan.com/audio/adhan/azan3.mp3",
      "https://cdn.aladhan.com/audio/adhans/a4.mp3",
    ],
  },
  mishary: {
    title: "Sheikh Mishary Rashid Alafasy",
    urls: [
      "https://www.islamcan.com/audio/adhan/azan20.mp3",
      "https://www.islamcan.com/audio/adhan/azan1.mp3",
    ],
  },
};

async function fetchAzanAudio(styleKey) {
  const style = AZAN_STYLES[styleKey] || AZAN_STYLES.makkah;
  const fallbacks = [...style.urls, ...AZAN_STYLES.makkah.urls, ...AZAN_STYLES.madinah.urls];
  let lastErr;
  for (const url of [...new Set(fallbacks)]) {
    try {
      const buf = await kit.getBuffer(url, 30000);
      if (buf && buf.length > 50 * 1024) return { buf, title: style.title };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Could not download Azan audio");
}

async function sendAyah(sock, msg, s, a, title) {
  const d = await kit.getJson(`https://api.alquran.cloud/v1/ayah/${s}:${a}/editions/quran-uthmani,ur.jalandhry,ar.alafasy`);
  const [ar, ur, au] = d.data;
  const text =
    `📖 *${title || "قرآنِ مجید"}*\n\n` +
    `🕌 *سورۃ:* ${ar.surah.name} — آیت ${ar.numberInSurah}\n\n` +
    `${ar.text}\n\n` +
    `🇵🇰 *اردو ترجمہ:*\n${ur.text}`;
  const rec = await kit.getBuffer(au.audio);
  await deliver(sock, msg, text, rec, { voiceAudio: rec, card: { title: `سورۃ ${ar.surah.name} — آیت ${ar.numberInSurah}`, arabic: ar.text } });
}

const DUROOD = [
  {
    n: "Durood-e-Ibrahimi",
    ar: "اللَّهُمَّ صَلِّ عَلَى مُحَمَّدٍ وَعَلَى آلِ مُحَمَّدٍ كَمَا صَلَّيْتَ عَلَى إِبْرَاهِيمَ وَعَلَى آلِ إِبْرَاهِيمَ إِنَّكَ حَمِيدٌ مَجِيدٌ، اللَّهُمَّ بَارِكْ عَلَى مُحَمَّدٍ وَعَلَى آلِ مُحَمَّدٍ كَمَا بَارَكْتَ عَلَى إِبْرَاهِيمَ وَعَلَى آلِ إِبْرَاهِيمَ إِنَّكَ حَمِيدٌ مَجِيدٌ",
    en: "O Allah, send prayers upon Muhammad and upon the family of Muhammad, as You sent prayers upon Ibrahim and upon the family of Ibrahim; indeed You are Praiseworthy and Glorious. O Allah, bless Muhammad and the family of Muhammad, as You blessed Ibrahim and the family of Ibrahim; indeed You are Praiseworthy and Glorious.",
  },
  {
    n: "Short Durood Shareef",
    ar: "صَلَّى اللَّهُ عَلَيْهِ وَآلِهِ وَسَلَّمَ",
    en: "May the peace and blessings of Allah be upon Prophet Muhammad (PBUH) and his noble family.",
  },
  {
    n: "Durood of Mercy",
    ar: "اللَّهُمَّ صَلِّ وَسَلِّمْ وَبَارِكْ عَلَى سَيِّدِنَا مُحَمَّدٍ وَعَلَى آلِهِ وَصَحْبِهِ أَجْمَعِينَ",
    en: "O Allah, send peace, mercy, and blessings upon our Master Muhammad (PBUH), his family, and all his companions.",
  },
  {
    n: "Durood for Forgiveness",
    ar: "اللَّهُمَّ صَلِّ عَلَى مُحَمَّدٍ النَّبِيِّ الْأُمِّيِّ وَعَلَى آلِهِ وَسَلِّمْ تَسْلِيمًا",
    en: "O Allah, send blessings and abundant peace upon Muhammad, the unlettered Prophet, and upon his family.",
  },
];

const KALMAS = [
  {
    n: "1st Kalma — Tayyab (Purity)",
    ar: "لَا إِلٰهَ إِلَّا اللّٰهُ مُحَمَّدٌ رَّسُوْلُ اللّٰهِ",
    en: "There is no god worthy of worship except Allah, and Muhammad (PBUH) is the Messenger of Allah.",
  },
  {
    n: "2nd Kalma — Shahadat (Testimony)",
    ar: "أَشْهَدُ أَنْ لَّا إِلٰهَ إِلَّا اللّٰهُ وَحْدَهُ لَا شَرِيْكَ لَهُ وَأَشْهَدُ أَنَّ مُحَمَّدًا عَبْدُهُ وَرَسُوْلُهُ",
    en: "I bear witness that there is no god except Allah, Alone without any partner, and I bear witness that Muhammad (PBUH) is His servant and Messenger.",
  },
  {
    n: "3rd Kalma — Tamjeed (Glorification)",
    ar: "سُبْحَانَ اللّٰهِ وَالْحَمْدُ لِلّٰهِ وَلَا إِلٰهَ إِلَّا اللّٰهُ وَاللّٰهُ أَكْبَرُ وَلَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِاللّٰهِ الْعَلِيِّ الْعَظِيْمِ",
    en: "Glory be to Allah, all praise belongs to Allah, there is no god except Allah, Allah is the Greatest, and there is no power or strength except with Allah, the Most High, the Most Great.",
  },
  {
    n: "4th Kalma — Tauheed (Oneness)",
    ar: "لَا إِلٰهَ إِلَّا اللّٰهُ وَحْدَهُ لَا شَرِيْكَ لَهُ لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ يُحْيِيْ وَيُمِيْتُ وَهُوَ حَيٌّ لَّا يَمُوْتُ أَبَدًا أَبَدًا ذُو الْجَلَالِ وَالْإِكْرَامِ بِيَدِهِ الْخَيْرُ وَهُوَ عَلَىٰ كُلِّ شَيْءٍ قَدِيْرٌ",
    en: "There is no god except Allah, Alone with no partner. To Him belongs all sovereignty and praise. He gives life and causes death, He is Ever-Living and never dies, Possessor of Majesty and Honor. In His hand is all good, and He has power over all things.",
  },
  {
    n: "5th Kalma — Astaghfar (Penitence)",
    ar: "أَسْتَغْفِرُ اللّٰهَ رَبِّيْ مِنْ كُلِّ ذَنْبٍ أَذْنَبْتُهُ عَمَدًا أَوْ خَطَأً سِرًّا أَوْ عَلَانِيَةً وَأَتُوْبُ إِلَيْهِ",
    en: "I seek forgiveness from Allah, my Lord, for every sin I committed knowingly or unknowingly, secretly or openly, and I turn to Him in repentance.",
  },
  {
    n: "6th Kalma — Radde Kufr (Refutation of Disbelief)",
    ar: "اَللّٰهُمَّ إِنِّيْ أَعُوْذُ بِكَ مِنْ أَنْ أُشْرِكَ بِكَ شَيْئًا وَّأَنَا أَعْلَمُ بِهِ وَأَسْتَغْفِرُكَ لِمَا لَا أَعْلَمُ بِهِ تُبْتُ عَنْهُ وَتَبَرَّأْتُ مِنَ الْكُفْرِ وَالشِّرْكِ",
    en: "O Allah, I seek refuge in You from knowingly associating anything with You, and I seek Your forgiveness for what I do not know. I repent from it and free myself from disbelief and polytheism.",
  },
];

const DUAS = [
  { n: "Before Eating", ar: "بِسْمِ اللّٰهِ وَعَلَىٰ بَرَكَةِ اللّٰهِ", en: "In the name of Allah and with the blessings of Allah." },
  { n: "After Eating", ar: "الْحَمْدُ لِلّٰهِ الَّذِيْ أَطْعَمَنَا وَسَقَانَا وَجَعَلَنَا مُسْلِمِيْنَ", en: "All praise is for Allah Who fed us, gave us drink, and made us Muslims." },
  { n: "Before Sleeping", ar: "اللّٰهُمَّ بِاسْمِكَ أَمُوْتُ وَأَحْيَا", en: "O Allah, in Your name I die (sleep) and I live (wake up)." },
  { n: "Upon Waking Up", ar: "الْحَمْدُ لِلّٰهِ الَّذِيْ أَحْيَانَا بَعْدَ مَا أَمَاتَنَا وَإِلَيْهِ النُّشُوْرُ", en: "All praise is for Allah Who gave us life after having taken it from us, and unto Him is the resurrection." },
  { n: "Leaving the House", ar: "بِسْمِ اللّٰهِ تَوَكَّلْتُ عَلَى اللّٰهِ وَلَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِاللّٰهِ", en: "In the name of Allah, I place my trust in Allah, and there is no power or strength except with Allah." },
  { n: "For Parents", ar: "رَّبِّ ارْحَمْهُمَا كَمَا رَبَّيَانِيْ صَغِيْرًا", en: "My Lord, have mercy upon them as they brought me up when I was small." },
  { n: "Increase in Knowledge", ar: "رَّبِّ زِدْنِيْ عِلْمًا", en: "My Lord, increase me in knowledge." },
  { n: "Good in Both Worlds", ar: "رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَّفِي الْآخِرَةِ حَسَنَةً وَّقِنَا عَذَابَ النَّارِ", en: "Our Lord, grant us good in this world and good in the Hereafter, and protect us from the punishment of the Fire." },
];

const QUOTES = [
  { u: "بے شک اللہ صبر کرنے والوں کے ساتھ ہے۔ (سورۃ البقرہ 2:153)" },
  { u: "بے شک مشکل کے ساتھ آسانی ہے۔ (سورۃ الشرح 94:6)" },
  { u: "تم مجھے یاد کرو، میں تمہیں یاد کروں گا۔ (سورۃ البقرہ 2:152)" },
  { u: "سن لو! اللہ کے ذکر سے ہی دلوں کو سکون ملتا ہے۔ (سورۃ الرعد 13:28)" },
  { u: "تم میں بہترین وہ ہے جو قرآن سیکھے اور سکھائے۔ (صحیح بخاری)" },
  { u: "اپنے بھائی کے سامنے مسکرانا صدقہ ہے۔ (جامع ترمذی)" },
  { u: "اعمال کا دارومدار نیتوں پر ہے۔ (صحیح بخاری)" },
  { u: "اللہ کی رحمت سے مایوس نہ ہو۔ (سورۃ الزمر 39:53)" },
  { u: "طاقتور وہ نہیں جو پہلوان کو پچھاڑ دے، بلکہ وہ ہے جو غصے میں خود پر قابو رکھے۔ (صحیح بخاری)" },
  { u: "پاکیزگی نصف ایمان ہے۔ (صحیح مسلم)" },
];
const QUOTES_OLD = [
  "Indeed, Allah is with the patient. (Surah Al-Baqarah 2:153)",
  "Indeed, with hardship comes ease. (Surah Ash-Sharh 94:6)",
  "So remember Me; I will remember you. (Surah Al-Baqarah 2:152)",
  "Unquestionably, by the remembrance of Allah hearts are assured. (Surah Ar-Ra'd 13:28)",
  "The best among you are those who learn the Quran and teach it. (Sahih al-Bukhari)",
  "Smiling in the face of your brother is charity. (Jami at-Tirmidhi)",
  "Actions are judged by intentions. (Sahih al-Bukhari)",
  "Do not despair of the mercy of Allah. (Surah Az-Zumar 39:53)",
  "The strong person is not the one who throws his opponent down, but the one who controls himself in anger. (Sahih al-Bukhari)",
  "Cleanliness is half of faith. (Sahih Muslim)",
];

const BOOKS = {
  bukhari: ["urd-bukhari", "صحیح البخاری", 7563],
  muslim: ["urd-muslim", "صحیح مسلم", 7500],
  abudawud: ["urd-abudawud", "سنن ابی داؤد", 5274],
  tirmidhi: ["urd-tirmidhi", "جامع الترمذی", 3956],
  ibnmajah: ["urd-ibnmajah", "سنن ابن ماجہ", 4341],
  nasai: ["urd-nasai", "سنن نسائی", 5758],
};

async function arEn(item, title) {
  const text = `${title}\n\n🕌 *عربی متن:*\n${item.ar}\n\n🇵🇰 *اردو:*\nاللہ تعالیٰ ہمیں اس دعا اور ذکر پر عمل کی توفیق عطا فرمائے۔`;
  const audio = await kit.arabicVoice(item.ar);
  return { text, audio, card: { title: title.replace(/[*🌹☪️🤲]/g, "").trim(), arabic: item.ar } };
}

module.exports = [
  wrap("azan", ["adhan", "azaan", "adhaan"], "Play authentic Azan (Adhan) voice audio. Usage: .azan [makkah|madinah|aqsa|mishary]", async (sock, msg, args) => {
    const key = String(args[0] || "makkah").toLowerCase();
    const styleKey = AZAN_STYLES[key] ? key : "makkah";
    const { buf, title } = await fetchAzanAudio(styleKey);
    const text =
      `🕌 *AZAN (CALL TO PRAYER)*\n` +
      `🎙️ *Recitation:* ${title}\n\n` +
      `اَللّٰهُ أَكْبَرُ، اَللّٰهُ أَكْبَرُ\n` +
      `أَشْهَدُ أَنْ لَا إِلٰهَ إِلَّا اللّٰهُ\n` +
      `أَشْهَدُ أَنَّ مُحَمَّدًا رَسُوْلُ اللّٰهِ\n` +
      `حَيَّ عَلَى الصَّلَاةِ — حَيَّ عَلَى الْفَلَاحِ\n` +
      `اَللّٰهُ أَكْبَرُ، اَللّٰهُ أَكْبَرُ — لَا إِلٰهَ إِلَّا اللّٰهُ\n\n` +
      `_Styles: .azan makkah | .azan madinah | .azan aqsa | .azan mishary_\n` +
      `_Prayer timings: .namaz Lahore_`;
    await deliver(sock, msg, text, buf, { voiceAudio: buf, maxVideoSec: 45, card: { title: "اذان", arabic: "اللّٰهُ أَكْبَرُ اللّٰهُ أَكْبَرُ أَشْهَدُ أَنْ لَا إِلٰهَ إِلَّا اللّٰهُ أَشْهَدُ أَنَّ مُحَمَّدًا رَسُولُ اللّٰهِ حَيَّ عَلَى الصَّلَاةِ حَيَّ عَلَى الْفَلَاحِ" } });
  }),

  wrap("namaz", ["prayertime", "prayer", "salah", "namaztime", "prayertimes"], "Prayer timings for any city (default: Lahore). Usage: .namaz [city]", async (sock, msg, args) => {
    const city = args.join(" ").trim() || "Lahore";
    const d = (await kit.getJson(`https://api.aladhan.com/v1/timingsByAddress?address=${encodeURIComponent(city)}&method=1&school=1`)).data;
    const t = d.timings;
    const hj = d.date.hijri;
    const text =
      `🕌 *PRAYER TIMINGS — ${city}*\n` +
      `📅 ${d.date.readable}\n` +
      `🌙 ${hj.day} ${hj.month.en} ${hj.year} AH\n\n` +
      `🌅 *Fajr:* ${t.Fajr}\n` +
      `☀️ *Sunrise:* ${t.Sunrise}\n` +
      `🌞 *Dhuhr:* ${t.Dhuhr}\n` +
      `🌤️ *Asr:* ${t.Asr}\n` +
      `🌇 *Maghrib:* ${t.Maghrib}\n` +
      `🌙 *Isha:* ${t.Isha}\n\n` +
      `_Use .azan to listen to the real Azan audio._`;
    const audio = await kit.urduVoice(
      `${city} کے لیے آج کی نماز کے اوقات۔ فجر ${t.Fajr}، ظہر ${t.Dhuhr}، عصر ${t.Asr}، مغرب ${t.Maghrib}، اور عشاء ${t.Isha} بجے۔`,
    );
    await deliver(sock, msg, text, audio, { card: { title: `نماز کے اوقات — ${city}`, arabic: `فجر ${t.Fajr}   ظہر ${t.Dhuhr}   عصر ${t.Asr}   مغرب ${t.Maghrib}   عشاء ${t.Isha}` } });
  }),

  wrap("quran", ["ayah", "ayat", "aayat"], "Quran ayah with Arabic recitation + English translation. Usage: .quran 2:255 (empty = random)", async (sock, msg, args) => {
    const m = String(args.join(" ")).match(/(\d{1,3})\s*[:\s]\s*(\d{1,3})/);
    let s, a;
    if (m) {
      s = +m[1];
      a = +m[2];
    } else {
      s = rnd(114);
      a = rnd(SURAH_AYAHS[s - 1]);
    }
    if (s < 1 || s > 114 || a < 1 || a > SURAH_AYAHS[s - 1]) {
      throw new Error("Invalid Surah/Ayah number. Example: .quran 2:255");
    }
    await sendAyah(sock, msg, s, a);
  }),

  wrap("surah", ["sura", "tilawat"], "Full Surah recitation by Mishary Rashid Alafasy. Usage: .surah 36", async (sock, msg, args) => {
    const s = parseInt(args[0], 10) || pick([1, 36, 55, 56, 67, 18, 112, 113, 114]);
    if (s < 1 || s > 114) throw new Error("Enter a Surah number from 1 to 114. Example: .surah 36");
    const info = (await kit.getJson(`https://api.alquran.cloud/v1/surah/${s}`)).data;
    const url = `https://cdn.islamic.network/quran/audio-surah/128/ar.alafasy/${s}.mp3`;
    const text =
      `📖 *Surah ${info.englishName}* (${info.name})\n\n` +
      `🔢 *Surah Number:* ${s}\n` +
      `📜 *Ayahs:* ${info.numberOfAyahs}\n` +
      `🕋 *Revelation:* ${info.revelationType}\n` +
      `🎙️ *Reciter:* Sheikh Mishary Rashid Alafasy\n\n` +
      `_Opening preview is in the video; the full Surah recitation is sent as audio below._`;
    await deliver(sock, msg, text, url, { maxVideoSec: 45, card: { title: `${info.name} — سورۃ نمبر ${s}`, arabic: "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ" } });
  }),

  wrap("ayatulkursi", ["ayatalkursi", "kursi"], "Ayat-ul-Kursi with recitation + English translation", async (sock, msg) =>
    sendAyah(sock, msg, 2, 255, "AYAT-UL-KURSI"),
  ),

  wrap("hadees", ["hadith", "hadis", "nabi", "sunnah"], "مستند حدیث اردو میں۔ استعمال: .hadees bukhari 1", async (sock, msg, args) => {
    let key = String(args[0] || "").toLowerCase();
    if (!BOOKS[key]) key = pick(Object.keys(BOOKS));
    const [ed, bookName, max] = BOOKS[key];
    const n = parseInt(args[1] || args[0], 10);
    let h = null;
    for (let i = 0; i < 4 && !h; i++) {
      const num = Number.isFinite(n) && i === 0 ? n : rnd(max);
      try {
        const d = await kit.getJson(`https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/${ed}/${num}.min.json`);
        const t = d.hadiths && d.hadiths[0] && String(d.hadiths[0].text || "").trim();
        if (t && t.length > 20) h = { num, t };
      } catch (_) {}
    }
    if (!h) throw new Error("Hadith could not be found. Try another number.");
    const body = h.t.length > 1500 ? h.t.slice(0, 1500) + "..." : h.t;
    const text = `📚 *حدیثِ رسول ﷺ*\n\n📘 *کتاب:* ${bookName}\n🔢 *حدیث نمبر:* ${h.num}\n\n${body}`;
    const audio = await kit.urduVoice(`${bookName}، حدیث نمبر ${h.num}۔ ${h.t.slice(0, 1200)}`);
    await deliver(sock, msg, text, audio, { card: { title: `${bookName} — حدیث نمبر ${h.num}`, arabic: h.t.slice(0, 420) } });
  }),

  wrap("durood", ["darood", "durud", "salawat"], "Durood Shareef with Arabic + English voice. Usage: .durood [1-4]", async (sock, msg, args) => {
    const i = parseInt(args[0], 10);
    const item = DUROOD[i >= 1 && i <= DUROOD.length ? i - 1 : Math.floor(Math.random() * DUROOD.length)];
    const r = await arEn(item, "🌹 *DUROOD SHAREEF* 🌹");
    await deliver(sock, msg, r.text + `\n\n_More: .durood 1 to ${DUROOD.length}_`, r.audio, { card: r.card });
  }),

  wrap("kalma", ["kalima", "kalimas"], "Six Kalimas with Arabic + English voice. Usage: .kalma 1-6", async (sock, msg, args) => {
    const i = parseInt(args[0], 10);
    const item = KALMAS[i >= 1 && i <= 6 ? i - 1 : 0];
    const r = await arEn(item, "☪️ *SIX KALIMAS*");
    await deliver(sock, msg, r.text + "\n\n_Switch: .kalma 1 to 6_", r.audio, { card: r.card });
  }),

  wrap("dua", ["duas", "masnoondua"], "Masnoon Dua with Arabic + English voice. Usage: .dua [1-8]", async (sock, msg, args) => {
    const i = parseInt(args[0], 10);
    const item = DUAS[i >= 1 && i <= DUAS.length ? i - 1 : Math.floor(Math.random() * DUAS.length)];
    const r = await arEn(item, "🤲 *MASNOON DUA*");
    await deliver(sock, msg, r.text + "\n\n_List: " + DUAS.map((d, k) => (k + 1) + ". " + d.n).join(" | ") + "_", r.audio, { card: r.card });
  }),

  wrap("hijri", ["islamicdate", "chand"], "Today's Islamic (Hijri) date", async (sock, msg) => {
    const now = new Date(Date.now() + 5 * 3600 * 1000);
    const dd = String(now.getUTCDate()).padStart(2, "0");
    const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
    const h = (await kit.getJson(`https://api.aladhan.com/v1/gToH/${dd}-${mm}-${now.getUTCFullYear()}`)).data.hijri;
    const text = `🌙 *ISLAMIC (HIJRI) DATE*\n\n📅 ${h.day} ${h.month.en} ${h.year} AH\n🗓️ ${h.weekday.en} (${h.month.ar})`;
    await deliver(sock, msg, text, await kit.urduVoice(`آج اسلامی ہجری تاریخ ${h.day} ${h.month.ar}، ${h.year} ہجری ہے۔`), { card: { title: "اسلامی تاریخ", arabic: `${h.day} ${h.month.ar} ${h.year} ھ` } });
  }),

  wrap("asmaulhusna", ["asma", "99names", "allahnames"], "99 Names of Allah. Usage: .asmaulhusna [1-99]", async (sock, msg, args) => {
    const n = Math.min(99, Math.max(1, parseInt(args[0], 10) || rnd(99)));
    const a = (await kit.getJson(`https://api.aladhan.com/v1/asmaAlHusna/${n}`)).data[0];
    const text = `✨ *ASMA-UL-HUSNA — ${n}/99*\n\n${a.name}\n*${a.transliteration}*\n📖 Meaning: ${a.en.meaning}`;
    const audio = await kit.joinAudio([
      await kit.arabicVoice(a.name),
      await kit.urduVoice(`${a.transliteration}۔ اللہ تعالیٰ کا ایک پیارا نام۔`),
    ]);
    await deliver(sock, msg, text, audio, { card: { title: `اسماء الحسنیٰ — ${n}/99`, arabic: a.name } });
  }),

  wrap("islamicquote", ["iquote", "islamicqoute", "bayan"], "Islamic quote with voice", async (sock, msg) => {
    const q = pick(QUOTES);
    await deliver(sock, msg, `💚 *اسلامی اقوال*\n\n${q.u}`, await kit.urduVoice(q.u), { card: { title: "اسلامی قول", arabic: q.u } });
  }),

  wrap("tasbeeh", ["tasbih", "zikr"], "Tasbeeh-e-Fatima with voice", async (sock, msg) => {
    const ar = "سُبْحَانَ اللّٰهِ، الْحَمْدُ لِلّٰهِ، اللّٰهُ أَكْبَرُ";
    const text =
      `📿 *TASBEEH-E-FATIMA*\n\n` +
      `🔹 *SubhanAllah* (سُبْحَانَ اللّٰهِ) — 33 times\n` +
      `🔹 *Alhamdulillah* (الْحَمْدُ لِلّٰهِ) — 33 times\n` +
      `🔹 *Allahu Akbar* (اللّٰهُ أَكْبَرُ) — 34 times\n\n` +
      `_Recite after every obligatory prayer._`;
    const audio = await kit.joinAudio([
      await kit.arabicVoice(ar),
      await kit.urduVoice("ہر نماز کے بعد 33 مرتبہ سبحان اللہ، 33 مرتبہ الحمد للہ، اور 34 مرتبہ اللہ اکبر پڑھیں۔"),
    ]);
    await deliver(sock, msg, text, audio, { card: { title: "تسبیحِ فاطمہ", arabic: ar } });
  }),

  wrap("jumma", ["jummamubarak", "jumuah"], "Jumma Mubarak greeting video", async (sock, msg) => {
    const t = "جمعہ مبارک! اللہ تعالیٰ آپ کی تمام دعائیں قبول فرمائے، گناہ معاف فرمائے اور دنیا و آخرت میں سکون اور خوشیاں عطا فرمائے۔ آمین۔";
    await deliver(sock, msg, `🕌 *جمعہ مبارک* 🕌\n\n${t}\n\n_جمعہ کے دن کثرت سے درود شریف پڑھیں۔_`, await kit.urduVoice(t), { card: { title: "جمعہ مبارک", arabic: t } });
  }),

  wrap("ramzan", ["ramadan", "roza"], "Sehri / Iftar timings and duas. Usage: .ramzan [city]", async (sock, msg, args) => {
    const city = args.join(" ").trim() || "Lahore";
    const t = (await kit.getJson(`https://api.aladhan.com/v1/timingsByAddress?address=${encodeURIComponent(city)}&method=1&school=1`)).data.timings;
    const text =
      `🌙 *RAMADAN TIMINGS — ${city}*\n\n` +
      `🍽️ *Sehri Ends:* ${t.Imsak}\n` +
      `🌇 *Iftar:* ${t.Maghrib}\n\n` +
      `🤲 *Dua for Fasting (Sehri):*\nوَبِصَوْمِ غَدٍ نَّوَيْتُ مِنْ شَهْرِ رَمَضَانَ\n_I intend to keep the fast for tomorrow in the month of Ramadan._\n\n` +
      `🤲 *Dua for Breaking Fast (Iftar):*\nاللّٰهُمَّ إِنِّيْ لَكَ صُمْتُ وَبِكَ آمَنْتُ وَعَلَيْكَ تَوَكَّلْتُ وَعَلَىٰ رِزْقِكَ أَفْطَرْتُ\n_O Allah, I fasted for You, I believe in You, I put my trust in You, and with Your sustenance I break my fast._`;
    await deliver(sock, msg, text, await kit.urduVoice(`${city} میں سحری ${t.Imsak} پر ختم ہوگی اور افطار ${t.Maghrib} پر ہوگا۔`), { card: { title: `رمضان — ${city}`, arabic: `سحری ${t.Imsak}   افطار ${t.Maghrib}` } });
  }),
];
