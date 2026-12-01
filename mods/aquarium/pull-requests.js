const repoPattern = "[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}";
const remotePattern = new RegExp("^(?:https://github\\.com/|git@github\\.com:|ssh://git@github\\.com(?::22)?/)(" + repoPattern + ")/?$", "i");
const prPattern = new RegExp("^https://github\\.com/(" + repoPattern + ")/pull/([1-9][0-9]*)$", "i");
const limit = 12;
const safeText = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 120);
const result = (state, note, items = []) => ({ state, note, items });

export function githubRepository(remote) {
  if (typeof remote !== "string") return null;
  const normalized = remote.trim().replace(/\.git\/?$/i, "");
  const repo = remotePattern.exec(normalized)?.[1] ?? null;
  if (!repo || [".", ".."].includes(repo.split("/")[1])) return null;
  return repo;
}

export async function loadPullRequests(exec, space) {
  if (!space || space.machine != null || typeof space.folder !== "string" || !space.folder.startsWith("/")) {
    return result("unsupported", "PRs are available for local GitHub projects.");
  }
  let origin;
  try {
    origin = await exec("/usr/bin/git", ["remote", "get-url", "origin"], { cwd: space.folder, timeout: 3000 });
  } catch {
    return result("unavailable", "Could not read this project’s Git origin.");
  }
  const repo = origin?.code === 0 ? githubRepository(origin.stdout) : null;
  if (!repo) return result("unsupported", "This project has no GitHub origin.");
  try {
    const prs = await exec("/opt/homebrew/bin/gh", ["pr", "list", "--repo", repo, "--state", "open", "--limit", String(limit), "--json", "number,title,isDraft,reviewDecision"], { cwd: space.folder, timeout: 9000 });
    if (prs?.code !== 0) return result("unavailable", "Could not load GitHub PRs. Check GitHub CLI sign-in or connection.");
    const data = JSON.parse(prs.stdout);
    if (!Array.isArray(data)) return result("unavailable", "GitHub did not return a PR list.");
    const items = data.slice(0, limit).flatMap((pr) => {
      if (!Number.isSafeInteger(pr?.number) || pr.number <= 0 || typeof pr.title !== "string") return [];
      const isDraft = pr.isDraft === true;
      const state = isDraft ? "draft" : ({ APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "review" }[pr.reviewDecision] ?? "open");
      return [{ number: pr.number, title: safeText(pr.title) || "Untitled PR", url: `https://github.com/${repo}/pull/${pr.number}`, state, isDraft }];
    });
    return result("ready", items.length ? "" : "No open pull requests.", items);
  } catch {
    return result("unavailable", "Could not load GitHub PRs. Check GitHub CLI sign-in or connection.");
  }
}

export async function openPullRequest(exec, pr) {
  const url = typeof pr?.url === "string" ? pr.url : "";
  const match = prPattern.exec(url);
  if (!match || String(pr.number) !== match[2] || [".", ".."].includes(match[1].split("/")[1])) return false;
  try {
    return (await exec("/usr/bin/open", [url], { timeout: 3000 }))?.code === 0;
  } catch {
    return false;
  }
}

const reviewOrder = ["changes", "review", "approved", "open", "draft"];
export const pullRequestStatus = (state) => ({
  changes: "Changes requested", review: "Awaiting review", approved: "Approved", open: "Open", draft: "Draft",
}[state] ?? "Open");

export function dockPullRequests(items) {
  const priority = (pr) => {
    const index = reviewOrder.indexOf(pr.state);
    return index === -1 ? reviewOrder.indexOf("open") : index;
  };
  return {
    rows: items.slice().sort((a, b) => priority(a) - priority(b) || b.number - a.number),
    reviewCount: items.filter((pr) => pr.state === "review").length,
    changesCount: items.filter((pr) => pr.state === "changes").length,
  };
}
