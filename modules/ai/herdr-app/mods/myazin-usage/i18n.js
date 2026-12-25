// The languages of the dashboard and the widget, the way myazin-cron does it. English is the
// source: the text in the code is the key, and a language maps keys to its own text ({0}, {1}
// are filled in). A list of three texts is one, few and many of {0}. Anything a language
// doesn't have stays English. Pure: no herdr or gpui-kit import, so `node --test` runs it.

const RU = {
  // Header and ranges
  "Usage": "Расход", "Reading usage…": "Читаю расход…", "Updated {0}": "Обновлено {0}",
  "{0} machines": ["{0} машина", "{0} машины", "{0} машин"],
  "24h": "24 ч", "7 days": "7 дней", "30 days": "30 дней", "All": "Всё",
  "Refresh": "Обновить", "Refresh (r)": "Обновить (r)", "Settings": "Настройки",
  "Show all projects (Backspace)": "Показать все проекты (Backspace)",
  // Limits
  "Limits": "Лимиты", "5 hours": "5 часов", "Week": "Неделя", "Month": "Месяц",
  "No limits yet.": "Лимитов пока нет.", "No limits reported yet.": "Данных о лимитах пока нет.",
  "No reading yet. Claude Code's statusline saves the five-hour and weekly limits to ~/.cache/herdr-app/myazin-usage/claude-quota.json after its next reply.":
    "Данных пока нет. Statusline в Claude Code запишет пятичасовой и недельный лимиты в ~/.cache/herdr-app/myazin-usage/claude-quota.json после следующего ответа.",
  "From {0}": "Данные с {0}", "From this computer": "Данные с этого компьютера",
  "Reset; awaiting a new reading": "Лимит сброшен, жду новых данных",
  "Starts with the next request": "Отсчёт начнётся со следующего запроса",
  "No reset time reported": "Время сброса неизвестно",
  "Used up · back {0}": "Исчерпан · сброс {0}",
  "May run out {0} · resets {1}": "Может закончиться {0} · сброс {1}",
  "Surge: may run out {0} · resets {1}": "Всплеск: может закончиться {0} · сброс {1}",
  "On pace for {0} · resets {1}": "При таком темпе {0} · сброс {1}",
  "{0} of {1}": "{0} из {1}",
  // The widget's last line
  "{0} is out until {1}": "{0}: исчерпан, сброс {1}", "{0} may run out {1}": "{0}: может закончиться {1}",
  "{0} in 7 days · lasts ~{1}": "{0} за 7 дней · хватит на ~{1}", "Balance only": "Известен только баланс",
  "Awaiting a reading": "Жду данных", "Resets {0} · on pace for {1}": "Сброс {0} · при таком темпе {1}",
  "Awaiting fresh readings": "Жду свежих данных", "All will last": "Всех лимитов хватит", "{0} will last": "{0}: лимита хватит",
  // Balances
  "balance": "баланс", "{0} left": "Осталось {0}", "not available": "недоступен",
  "{0} spent in 7 days · lasts ~{1} at that rate": "{0} за 7 дней · при таком темпе хватит на ~{1}",
  "No forecast for {0}": "Для {0} прогноза нет", "No priced spend in 7 days": "За 7 дней нет расхода с известной ценой",
  "Cost {0}": "Стоимость {0}", "{0} days": ["{0} день", "{0} дня", "{0} дней"],
  // Totals and bars
  "Tokens": "Токены", "Cost": "Стоимость", "Replies": "Ответы", "Cached": "Из кэша",
  "{0}% vs previous": "{0}% к прошлому периоду", "{0}% of tokens have no price": "у {0}% токенов нет цены",
  "of tokens read from cache": "токенов прочитано из кэша",
  "Input {0} · output {1} · cache read {2} · cache write {3}": "Ввод {0} · вывод {1} · чтение кэша {2} · запись в кэш {3}",
  "API prices: what the same tokens would cost without a subscription. Pi reports its own; Claude Code and Codex use Pi's price table and the prices setting.":
    "Цены API: сколько стоили бы те же токены без подписки. Pi сообщает стоимость сам, для Claude Code и Codex взяты таблица цен Pi и настройка prices.",
  "Tokens by hour": "Токены по часам", "Tokens by day": "Токены по дням", "Tokens by month": "Токены по месяцам",
  // Lists
  "Projects": "Проекты", "Models": "Модели", "Biggest sessions": "Самые большие сессии", "Machines": "Машины",
  "no price": "нет цены", "(no folder)": "(без папки)", "This computer": "Этот компьютер",
  "{0} more, {1} together.": "Ещё {0}, вместе {1}.", "{0} more.": "Ещё {0}.",
  "Nothing in this range.": "За этот период ничего нет.", "No sessions in this range.": "За этот период сессий нет.",
  "Not read yet.": "Данных пока нет.", "({0} expected)": "(нужен {0})", "read in {0} ms": "прочитано за {0} мс",
  // The year
  "The year": "Год", "No usage in the last year.": "За последний год расхода нет.", "Busiest {0}": "Больше всего {0}",
  "{0} active days": ["{0} активный день", "{0} активных дня", "{0} активных дней"],
  "longest streak {0} days": ["самая длинная серия {0} день", "самая длинная серия {0} дня", "самая длинная серия {0} дней"],
  "Problems": "Проблемы",
  // Time and numbers (model.js)
  "never": "никогда", "just now": "только что", "{0}m ago": "{0} мин назад", "{0}h ago": "{0} ч назад", "{0}d ago": "{0} дн. назад",
  "{0}m": "{0} мин", "{0}h": "{0} ч", "{0}d": ["{0} день", "{0} дня", "{0} дней"],
  "{0} months": ["{0} месяц", "{0} месяца", "{0} месяцев"], "{0} years": ["{0} год", "{0} года", "{0} лет"],
  "{0}k": "{0} тыс.", "{0}M": "{0} млн", "{0}B": "{0} млрд",
  // What the collector and the settings report
  "timed out": "истекло время ожидания", "network error": "ошибка сети", "unreadable reply": "ответ не удалось разобрать",
  "request refused": "запрос отклонён", "cost request refused": "запрос стоимости отклонён", "read error": "ошибка чтения",
  "no balance in the reply": "в ответе нет баланса", "no quota in the reply": "в ответе нет квоты",
  "another scan is still running": "предыдущее чтение ещё не закончилось", "collector failed": "сборщик завершился с ошибкой",
  "prices is not valid JSON": "в настройке prices неверный JSON",
  "Node.js is not installed there (Node 26 is expected).": "Там не установлен Node.js (нужен Node 26).",
};

// Messages with a value inside, which can't be keys: the English pattern, then the text.
const RU_PATTERNS = [
  [/^(\d+)h$/, "$1 ч"],
  [/(\d+) resets? left$/, "осталось сбросов: $1"],
  [/^(\w+) is not set in the environment or the shell$/, "переменная $1 не задана ни в окружении, ни в shell"],
  [/^(\w+) was refused, copy the (\S+) cookie from (\S+) again$/, "$1 не принят, скопируй cookie $2 с $3 заново"],
  [/^(\w+) has expired, copy the (\S+) cookie from (\S+) again$/, "срок $1 истёк, скопируй cookie $2 с $3 заново"],
  [/^(\w+) has expired, copy (\S+) from (\S+) again$/, "срок $1 истёк, скопируй $2 с $3 заново"],
  [/^(\w+) expires within 3 days, copy the (\S+) cookie from (\S+) again$/, "срок $1 истечёт в ближайшие 3 дня, скопируй cookie $2 с $3 заново"],
  [/^Node (\S+); Node 26 is expected$/, "Установлен Node $1, нужен Node 26"],
  [/^node exited with (.*)$/, "node завершился с кодом $1"],
  [/^(.*) could not be read; it was left as it is$/, "Не удалось прочитать $1, файл оставлен без изменений"],
  [/^mod\.json could not be read: (.*)$/s, "не удалось прочитать mod.json: $1"],
  [/^(\S+) is not a setting$/, "настройки $1 нет"],
  [/^(\S+) must be an object$/, "$1 должно быть объектом"],
  [/^(\S+) should be a (\w+)$/, "$1 должно иметь тип $2"],
];

const TEXTS = { ru: [RU, RU_PATTERNS] };

// Which of the three texts a number takes: 1 день, 2 дня, 5 дней.
function form(n) {
  const tens = n % 100;
  const ones = n % 10;
  if (ones === 1 && tens !== 11) return 0;
  return ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? 1 : 2;
}

// `key` in `lang`, with {0}, {1}... filled from `args`. Also takes a finished English message
// and gives it back translated when the language knows it.
export function say(lang, key, ...args) {
  const [texts, patterns] = TEXTS[lang] ?? [{}, []];
  let text = Object.hasOwn(texts, key) ? texts[key] : null;
  if (Array.isArray(text)) text = text[form(Number(args[0]))];
  if (text === null) {
    const hit = patterns.find(([re]) => re.test(key));
    text = hit ? key.replace(hit[0], hit[1]) : key;
  }
  return args.length ? text.replace(/\{(\d+)\}/g, (_m, i) => args[i]) : text;
}

// A problem as the collector words it: "<who>: <what>", where only <what> has a translation.
export function sayProblem(lang, text) {
  const whole = say(lang, text);
  if (whole !== text) return whole;
  const at = text.lastIndexOf(": ");
  return at < 0 ? text : `${text.slice(0, at)}: ${say(lang, text.slice(at + 2))}`;
}

// The keys a language has, for the test that checks the code's keys against it.
export const keys = (lang) => Object.keys(TEXTS[lang]?.[0] ?? {});

// The language shown, from settings.language in mod.json (main.js reads it at start).
let chosen = "en";
export const setLanguage = (lang) => { chosen = TEXTS[lang] ? lang : "en"; };
export const language = () => chosen;
export const L = (key, ...args) => say(chosen, key, ...args);
export const problemText = (text) => sayProblem(chosen, text);
