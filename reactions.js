"use strict";
const RoomReactions = (() => {
  const defaults = new Map([
  ["😏", "Ухмылка"], ["🤯", "Взорванный мозг"], ["🫪", "Искажённое лицо"], ["😍", "В восторге"],
  ["😘", "Поцелуй"], ["🖕", "Средний палец"], ["🤣", "Смех"], ["🤨", "Сомнение"],
  ["😎", "Круто"], ["🥱", "Зевок"], ["🤬", "Ярость"], ["☹️", "Грусть"]
  ]);
  const pictograph = String.raw`\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?`;
  const emoji = new RegExp(String.raw`^(?:${pictograph}(?:\u200D${pictograph})*|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F\u20E3|\u{1F3F4}[\u{E0061}-\u{E007A}]{1,6}\u{E007F})(?![\s\S])`, "u");
  const valid = text => typeof text === "string" && text.length <= 40 && (defaults.has(text) || emoji.test(text));
  return {defaults, valid};
})();
if (typeof module !== "undefined") module.exports = RoomReactions;
