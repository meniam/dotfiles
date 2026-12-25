// The Russian texts: node --test tests/
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { keys, language, say, sayProblem, setLanguage } from "../i18n.js";
import * as M from "../model.js";

const HOUR = 3600e3;
const NOW = Date.UTC(2026, 11, 13, 12, 0); // Sunday, 15:00 in Moscow
afterEach(() => setLanguage("en"));

test("English is the key, and an unknown language is English", () => {
  assert.equal(say("en", "{0} machines", 2), "2 machines");
  setLanguage("xx");
  assert.equal(language(), "en");
});

test("Russian counts take their form", () => {
  const months = (n) => say("ru", "{0} months", n);
  assert.deepEqual([1, 2, 5, 11, 12, 21, 22].map(months), ["1 месяц", "2 месяца", "5 месяцев", "11 месяцев", "12 месяцев", "21 месяц", "22 месяца"]);
});

test("Russian numbers, dates and spans", () => {
  setLanguage("ru");
  assert.equal(M.group(35273), "35\u00a0273");
  assert.equal(M.fmtTokens(8_100_000_000), "8,1 млрд");
  assert.equal(M.fmtCost(39.54, true), "≈$39,54");
  assert.equal(M.fmtPct(4.7), "4,7%");
  assert.equal(M.fmtWhen(NOW + 2 * HOUR, NOW, 180), "в 17:00");
  assert.equal(M.fmtWhen(NOW + 24 * HOUR, NOW, 180), "пн в 15:00");
  assert.equal(M.fmtWhen(NOW + 10 * 24 * HOUR, NOW, 180), "23 дек");
  assert.equal(M.fmtDay("2020-11-26"), "26 ноя 2020");
  assert.equal(M.fmtAgo(NOW - 8 * HOUR, NOW), "8 ч назад");
  assert.equal(M.fmtSpan(5.5 * HOUR), "5 ч 30 мин");
});

test("the collector's messages keep who they are about", () => {
  assert.equal(
    sayProblem("ru", "qwen: QWEN_REFRESH_TOKEN was refused, copy the refresh_token cookie from chat.qwen.ai again"),
    "qwen: QWEN_REFRESH_TOKEN не принят, скопируй cookie refresh_token с chat.qwen.ai заново",
  );
  assert.equal(sayProblem("ru", "claude: a.jsonl: read error"), "claude: a.jsonl: ошибка чтения");
  assert.equal(sayProblem("ru", "zai: HTTP 500"), "zai: HTTP 500");
  assert.equal(say("ru", "pro · 2 resets left"), "pro · осталось сбросов: 2");
});

// A key renamed in the code and not in i18n.js would quietly show English.
test("Russian has every text the code uses", () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  const used = new Set(["24h", "7 days", "30 days", "All", "5 hours", "Week", "Month"]);
  for (const m of (read("main.js") + read("model.js")).matchAll(/\bL\("((?:[^"\\]|\\.)*)"/g)) used.add(m[1]);
  assert.ok(used.size > 80, `found only ${used.size} keys: the scan is broken`);
  const said = (text) => sayProblem("ru", text) !== text;
  const have = new Set(keys("ru"));
  assert.deepEqual([...used].filter((k) => !have.has(k)), []);
  const errors = [...read("collect.mjs").matchAll(/(?:new Error\(|error: |warning: |\? |: )"([^"]* [^"]*)"/g)].map((m) => m[1]).filter((x) => /token|expire|refused|reply|error|environment|running|failed|timed/i.test(x));
  assert.ok(errors.length > 10);
  assert.deepEqual(errors.filter((x) => !said(x)), []);
});
