// GitHub through the gh CLI, with the person's own login: no token setting, no helper.
// Run through the login shell's PATH (shell.js), since Herdr's own has no Homebrew.
// The radar and its one-line recap follow pr-radar (nico-c-hublo/pr-radar, MIT): one
// GraphQL query for your open pull requests and the reviews asked of you.
import { run } from "./shell.js";

export async function gh(args) {
  let result;
  try {
    result = await run("gh", args, { timeout: 60000 });
  } catch (error) {
    throw Error(`gh can't start: ${error?.message ?? error}`);
  }
  if (result.code === 127) throw Error("gh isn't installed");
  if (result.code !== 0) {
    const text = (result.stderr || result.stdout).trim();
    if (/gh auth login|not logged in/i.test(text)) throw Error("gh isn't logged in: run `gh auth login`");
    throw Error(text.split("\n")[0] || `gh exited ${result.code}`);
  }
  return result.stdout;
}

const CI = { SUCCESS: "success", FAILURE: "failed", ERROR: "failed", PENDING: "pending", EXPECTED: "pending" };

const FIELDS = `number title url isDraft mergeable mergeStateStatus reviewDecision
  repository { nameWithOwner }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }`;

const QUERY = `query($mine: String!, $asked: String!) {
  viewer { login }
  mine: search(query: $mine, type: ISSUE, first: 30) { nodes { ... on PullRequest { ${FIELDS} } } }
  asked: search(query: $asked, type: ISSUE, first: 30) { nodes { ... on PullRequest { ${FIELDS} } } }
}`;

const pr = (p) => {
  const commit = p.commits?.nodes?.[0]?.commit;
  return {
    key: `${p.repository.nameWithOwner}#${p.number}`,
    repo: p.repository.nameWithOwner,
    number: p.number,
    title: p.title,
    url: p.url,
    draft: p.isDraft,
    conflicts: p.mergeable === "CONFLICTING" || p.mergeStateStatus === "DIRTY",
    behind: p.mergeStateStatus === "BEHIND",
    ready: p.mergeStateStatus === "CLEAN" || p.mergeStateStatus === "HAS_HOOKS",
    decision: p.reviewDecision ?? null,
    oid: commit?.oid ?? null,
    ci: CI[commit?.statusCheckRollup?.state] ?? null,
  };
};

// -> { me, mine: [pr], asked: [pr] }
export async function readRadar() {
  const base = "is:pr is:open archived:false";
  const out = await gh([
    "api",
    "graphql",
    "-f",
    `query=${QUERY}`,
    "-f",
    `mine=${base} author:@me`,
    "-f",
    `asked=${base} review-requested:@me`,
  ]);
  const data = JSON.parse(out).data;
  if (!data) throw Error("GitHub returned no data");
  const list = (search) => (search?.nodes ?? []).filter((p) => p?.number).map(pr);
  return { me: data.viewer.login, mine: list(data.mine), asked: list(data.asked) };
}

// Where a pull request stands, most pressing first, and whether it waits on you.
export function recap(p, asked) {
  if (asked) return { text: "waiting for your review", you: true };
  if (p.conflicts) return { text: "has conflicts", you: true };
  if (p.ci === "failed") return { text: "CI failed", you: true };
  if (p.decision === "CHANGES_REQUESTED") return { text: "changes requested", you: true };
  if (p.draft) return { text: "draft", you: false };
  if (p.ci === "pending") return { text: "CI running", you: false };
  if (p.behind) return { text: "behind its base", you: true };
  if (p.decision === "APPROVED" && p.ready) return { text: "approved, ready to merge", you: true };
  if (p.decision === "REVIEW_REQUIRED") return { text: "waiting for review", you: false };
  return { text: p.ready ? "ready to merge" : "open", you: p.ready };
}

// What changed since the last check, as toasts: [{ title, body, level }]. `seen` null is
// the first check, which only records, so a restart doesn't repeat old news.
export function announce(radar, seen) {
  const next = { asked: radar.asked.map((p) => p.key), mine: {} };
  const toasts = [];
  for (const p of radar.asked)
    if (seen && !seen.asked.includes(p.key))
      toasts.push({ title: `Review requested: ${p.repo}#${p.number}`, body: p.title, level: "warning" });
  for (const p of radar.mine) {
    const before = seen?.mine?.[p.key];
    next.mine[p.key] = { oid: p.oid, ci: p.ci, decision: p.decision };
    if (!seen) continue;
    if (p.ci === "failed" && !(before?.oid === p.oid && before?.ci === "failed"))
      toasts.push({ title: `CI failed: ${p.repo}#${p.number}`, body: p.title, level: "error" });
    if (before && p.decision && p.decision !== before.decision && p.decision !== "REVIEW_REQUIRED")
      toasts.push({
        title: `${p.decision === "APPROVED" ? "Approved" : "Changes requested"}: ${p.repo}#${p.number}`,
        body: p.title,
        level: p.decision === "APPROVED" ? "success" : "warning",
      });
  }
  return { next, toasts };
}

// A check run or status context as `gh pr list` gives it -> "failed" | "pending" | "success".
function checkState(c) {
  const value = (c.conclusion || c.state || "").toUpperCase();
  if (["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(value)) return "failed";
  if (c.status && c.status !== "COMPLETED") return "pending";
  if (["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS"].includes(value)) return "pending";
  return "success";
}

const PR_FIELDS =
  "number,title,url,isDraft,author,headRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,reviewRequests,updatedAt";

// The repository's open pull requests, in the radar's shape plus author, branch and
// whether a review is asked of `me`.
export async function readRepoPRs(repo, me) {
  const out = await gh(["pr", "list", "--repo", repo, "--state", "open", "--limit", "50", "--json", PR_FIELDS]);
  return JSON.parse(out).map((p) => {
    const checks = (p.statusCheckRollup ?? []).map(checkState);
    return {
      key: `${repo}#${p.number}`,
      repo,
      number: p.number,
      title: p.title,
      url: p.url,
      draft: p.isDraft,
      author: p.author?.login ?? "",
      branch: p.headRefName,
      updated: p.updatedAt,
      conflicts: p.mergeable === "CONFLICTING" || p.mergeStateStatus === "DIRTY",
      behind: p.mergeStateStatus === "BEHIND",
      ready: p.mergeStateStatus === "CLEAN" || p.mergeStateStatus === "HAS_HOOKS",
      decision: p.reviewDecision || null,
      ci: checks.includes("failed") ? "failed" : checks.includes("pending") ? "pending" : checks.length ? "success" : null,
      asked: Boolean(me) && (p.reviewRequests ?? []).some((r) => r.login === me),
      mine: Boolean(me) && p.author?.login === me,
    };
  });
}
