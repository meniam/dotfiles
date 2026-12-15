// Herdr isolates mods. Keep this display-only helper identical in each consumer.
import { shared } from "herdr";

export const HIDE_NAMES = "myazin.hide-names";
const starts = "Alder Amber Apple Ash Aspen Bay Birch Blue Cedar Cherry Clear Cloud Copper Coral Dawn East Elm Fern Fox Glen Gold Green Hazel High Ivy Jade Lake Maple Moon North Oak Pine Red River Rose Silver Snow South Star Stone Sun West White Willow Wind Wood".split(" ");
const ends = "bank bay beach bell bird bloom bridge brook cliff cloud coast creek dale falls field finch ford forest fox gate grove harbor haven hill lake land leaf light meadow mill mist moon park peak pine point port ridge rock shore spring stone trail vale view wave well wind wood".split(" ");

function alias(value) {
  if (!value || value === "~") return value;
  let hash = 2166136261;
  for (const ch of value) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619) >>> 0;
  const name = starts[hash % starts.length] + ends[(hash >>> 16) % ends.length];
  return name === value ? name + "s" : name;
}

function branch(value) {
  if (!value || /^(main|master|develop|dev|staging|production|trunk|HEAD|detached|\(detached\))$/.test(value)) return value;
  const prefix = value.match(/^(?:feat|feature|fix|bugfix|hotfix|release|chore|refactor|docs|test|ci|perf|build)\//)?.[0] ?? "";
  return prefix + alias(value.slice(prefix.length)).toLowerCase();
}

const plain = (value) => value;
const visible = { hidden: false, name: plain, tab: plain, branch: plain };
const hidden = {
  hidden: true, name: alias, branch,
  tab: (value, program) => value === program || /^\d+$/.test(value) ? value : alias(value),
};

export function displayNames() {
  return shared(HIDE_NAMES) ? hidden : visible;
}
