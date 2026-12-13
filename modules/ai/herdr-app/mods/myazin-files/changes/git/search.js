// What the Git tabs' search finds. Changes: the files whose path holds every word typed.
// Commits: the history whose message or author holds the text, and a commit whose hash
// starts with it. Plain data and Git reads, no Herdr calls.
import { readLog } from "./reads.js";

export const wordsOf = (text) => String(text ?? "").toLowerCase().split(/\s+/).filter(Boolean);

// Every word somewhere in the path, case aside: "src test" finds src/foo/test.js.
export const pathMatches = (path, words) => {
  const lower = String(path).toLowerCase();
  return words.every((word) => lower.includes(word));
};

const looksLikeHash = (text) => /^[0-9a-f]{4,40}$/i.test(text);

// Git ANDs --grep with --author, so the message and the author are asked apart and the two
// lists merged, newest first. `limit` grows with Load more; each read starts at the top, so
// the merged list never skips a commit. A hash is looked up once, ahead of the rest.
export async function readSearch(git, text, limit) {
  const query = String(text).trim();
  const plain = ["--regexp-ignore-case", "--fixed-strings"];
  const [byMessage, byAuthor] = await Promise.all([
    readLog(git, limit, 0, [...plain, `--grep=${query}`]),
    readLog(git, limit, 0, [...plain, `--author=${query}`]),
  ]);
  const byHash = looksLikeHash(query) ? await readHash(git, query) : [];
  return mergeFound(byHash, byMessage, byAuthor, limit);
}

async function readHash(git, prefix) {
  const found = await git(["rev-parse", "--verify", "--quiet", `${prefix}^{commit}`]);
  if (found.code !== 0) return [];
  try {
    return await readLog(git, 1, 0, [found.stdout.trim()]);
  } catch {
    return [];
  }
}

// `done`: neither list was cut at the limit, so Load more would find nothing new. A list cut
// at the limit may lack commits older than its last one, so the merge stops there.
export function mergeFound(byHash, byMessage, byAuthor, limit) {
  const cut = [byMessage, byAuthor].filter((list) => list.length >= limit).map((list) => list[list.length - 1].at);
  const oldest = cut.length ? Math.max(...cut) : -Infinity;
  const seen = new Set();
  const commits = [];
  const add = (commit) => {
    if (seen.has(commit.hash)) return;
    seen.add(commit.hash);
    commits.push(commit);
  };
  byHash.forEach(add);
  [...byMessage, ...byAuthor].filter((c) => c.at >= oldest).sort((a, b) => b.at - a.at).forEach(add);
  return { commits, done: !cut.length };
}
