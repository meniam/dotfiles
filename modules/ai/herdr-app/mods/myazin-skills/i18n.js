// The window's languages, the way Myazin's Usage does it: the English text in the code is the
// key, a language maps keys to its own ({0}, {1} are filled in). A list of three texts is one,
// few and many of {0}. What a language doesn't have stays English. Pure, so tests can run it.

const RU = {
  "Skills": "Скиллы", "Reading skills…": "Читаю скиллы…", "Everything is in place": "Всё на месте",
  "{0} links to fix": ["{0} ссылка не совпадает", "{0} ссылки не совпадают", "{0} ссылок не совпадают"],
  "{0} places taken": ["{0} место занято", "{0} места занято", "{0} мест занято"],
  "Sync": "Синхронизировать", "Make the links match skills.json": "Привести ссылки к skills.json",
  "Check for updates": "Проверить обновления", "Checked {0}": "Проверено {0}", "Asking GitHub…": "Спрашиваю GitHub…",
  "Read again": "Перечитать", "Settings": "Настройки",
  "Library": "Библиотека", "Outside": "Вне библиотеки", "Plugins": "Плагины", "Doubles": "Дубликаты", "Trash": "Корзина",
  "All": "Все", "On": "Включены", "Off": "Выключены", "Updates": "Обновления",
  "Search by name and description": "Поиск по имени и описанию",
  "Shared": "Общая папка", "Claude Code": "Claude Code", "Codex": "Codex", "Pi": "Pi",
  "on": "включён", "off": "выключен", "sees it through {0}": "видит через «{0}»", "not installed": "агент не установлен",
  "taken by a folder of its own": "место занято отдельной папкой", "taken by a link elsewhere": "место занято чужой ссылкой",
  "dead link": "битая ссылка", "the link is missing": "ссылки не хватает", "the link is not wanted": "лишняя ссылка",
  "Turn on": "Включить", "Turn off": "Выключить",
  "Turned on {0}": "{0} включён", "Turned off {0}": "{0} выключен",
  "Linked": "Подключён", "Source": "Источник", "Files": "Файлы", "Description": "Описание",
  "own": "свой", "built from {0} sources": ["собран из {0} источника", "собран из {0} источников", "собран из {0} источников"],
  "edited here": "есть правки", "in development": "в разработке", "no meta.json": "нет meta.json", "unknown": "неизвестен",
  "up to date": "без изменений", "changed upstream": "изменился в источнике", "gone upstream": "пропал из источника",
  "can't compare": "сравнить не удалось", "update": "обновление",
  "Open the folder": "Открыть папку", "Copy the path": "Скопировать путь", "Copied": "Скопировано",
  "Open on GitHub": "Открыть на GitHub", "Compare on GitHub": "Сравнить на GitHub",
  "Update with an agent…": "Обновить с агентом…", "Move to trash…": "В корзину…",
  "Move {0} to the trash?": "Убрать {0} в корзину?", "Its links go too. You can bring it back.": "Ссылки на него тоже уйдут. Вернуть можно в любой момент.",
  "You can bring it back.": "Вернуть можно в любой момент.",
  "Move to trash": "В корзину", "Cancel": "Отмена", "Restore": "Вернуть", "Move to the library": "Перенести в библиотеку",
  "Moved {0} to the trash": "{0} в корзине", "Restored {0}": "{0} возвращён", "Moved {0} to the library": "{0} теперь в библиотеке",
  "Links synced": "Ссылки приведены в порядок",
  "{0} updates found": ["Найдено {0} обновление", "Найдено {0} обновления", "Найдено {0} обновлений"], "No updates": "Обновлений нет",
  "Part of the agent": "Часть самого агента", "A link elsewhere": "Ссылка в другое место", "A dead link": "Битая ссылка",
  "A folder of its own": "Отдельная папка", "the library has it too": "в библиотеке есть такой же",
  "This place is read only here.": "Здесь только просмотр.",
  "every project": "все проекты",
  "{0} places": ["{0} место", "{0} места", "{0} мест"], "An agent may load any of these.": "Агент может загрузить любой из них.",
  "Nothing matches": "Ничего не нашлось", "Try another word": "Попробуй другое слово", "Nothing here": "Здесь пусто",
  "Pick a skill": "Выбери скилл", "No agent is installed to start.": "Нет установленного агента, которого можно запустить.",
  "Reading…": "Читаю…", "This file could not be read.": "Файл не прочитать.", "Too large to show.": "Файл слишком большой, чтобы показать.",
  "{0} more": "ещё {0}", "Show less": "Свернуть",
  "pick": "выбрать", "on or off": "вкл/выкл", "section": "раздел", "close": "закрыть",
  "just now": "только что", "{0} min ago": "{0} мин назад", "{0} h ago": "{0} ч назад", "{0} d ago": "{0} дн назад",
};
const TEXTS = { ru: RU };

// Which of the three texts a number takes: 1 скилл, 2 скилла, 5 скиллов.
function form(n) {
  const tens = n % 100;
  const ones = n % 10;
  if (ones === 1 && tens !== 11) return 0;
  return ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? 1 : 2;
}

export function say(lang, key, ...args) {
  const texts = TEXTS[lang] ?? {};
  let text = Object.hasOwn(texts, key) ? texts[key] : key;
  if (Array.isArray(text)) text = text[form(Number(args[0]))];
  return args.length ? text.replace(/\{(\d+)\}/g, (_m, i) => args[i]) : text;
}

export const keys = (lang) => Object.keys(TEXTS[lang] ?? {});
let chosen = "en";
export const setLanguage = (lang) => { chosen = TEXTS[lang] ? lang : "en"; };
export const L = (key, ...args) => say(chosen, key, ...args);
