import assert from "node:assert/strict";
import { dockPullRequests, githubRepository, loadPullRequests, openPullRequest, pullRequestStatus } from "../mods/aquarium/pull-requests.js";
for (const remote of ["https://github.com/org/repo.git", "git@github.com:org/repo.git", "ssh://git@github.com:22/org/repo.git", "https://github.com/org/repo/"]) {
  assert.equal(githubRepository(remote), "org/repo");
}
for (const remote of ["https://github.com.attacker.test/org/repo", "https://username@github.com/org/repo", "https://github.com/org/..", "https://github.com/org/repo?x=y", "https://github.com/org/repo\nhttps://github.com/other/repo"]) {
  assert.equal(githubRepository(remote), null);
}
const ok = (stdout) => ({ code:0, stdout });
const calls=[];
const exec = async (program, args, options) => {
  calls.push({program,args,options});
  if (program.endsWith("/git")) return ok("git@github.com:org/repo.git\n");
  return ok(JSON.stringify([{number:2,title:"Draft\n change",isDraft:true},{number:3,title:"review me",reviewDecision:"REVIEW_REQUIRED"},{number:1,title:"ordinary PR"},{number:-5,title:"bad"}]));
};
const space={id:"p1",folder:"/tmp/owner repo",machine:null};
const r=await loadPullRequests(exec,space);
assert.equal(r.state,"ready");
assert.deepEqual(r.items.map(x=>[x.number,x.title,x.state]),[[2,"Draft  change","draft"],[3,"review me","review"],[1,"ordinary PR","open"]]);
assert.equal(calls[0].options.cwd,space.folder);
assert.deepEqual(calls[1].args.slice(0,6),["pr","list","--repo","org/repo","--state","open"]);
assert.equal((await loadPullRequests(()=>{throw Error("should not run")}, {...space,machine:"remote"})).state,"unsupported");
assert.equal((await loadPullRequests(async()=>({code:1}),space)).state,"unsupported");
assert.equal((await loadPullRequests(async(program)=>program.endsWith("/git")?ok("https://github.com/org/repo"):ok("<forbidden>"),space)).state,"unavailable");
let opened=[];
assert.equal(await openPullRequest(async(p,a)=>{opened.push([p,a]);return {code:0}},r.items[0]),true);
assert.deepEqual(opened,[["/usr/bin/open",["https://github.com/org/repo/pull/2"]]]);
for (const url of ["https://example.com/org/repo/pull/2","https://github.com/org/repo/pull/3","https://github.com/org/repo/pull/2?token=x"]) {
  assert.equal(await openPullRequest(()=>{throw Error("must not run")},{number:2,url}),false);
}
console.log("PR adapter fixtures passed: origin pinning, local-only scope, review/draft labels, failures and safe link opening.");

const mockRows = ["draft", "open", "review", "approved", "review", "changes", "future"]
  .map((state, i) => ({ number: i + 1, state }));
const dock = dockPullRequests(mockRows);
assert.deepEqual(dock.rows.map(pr => pr.number), [6, 5, 3, 4, 7, 2, 1]);
assert.equal(dock.changesCount, 1);
assert.equal(dock.reviewCount, 2);
assert.deepEqual(mockRows.map(pr => pr.number), [1, 2, 3, 4, 5, 6, 7]);
assert.deepEqual(dockPullRequests([]), { rows: [], changesCount: 0, reviewCount: 0 });
assert.equal(pullRequestStatus("changes"), "Changes requested");
assert.equal(pullRequestStatus("review"), "Awaiting review");
assert.equal(pullRequestStatus("future"), "Open");
