import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { projectKey, sameRoot, spaceModel, statusLabel } from "../mods/aquarium/space-model.js";

import { dockPullRequests, pullRequestStatus } from "../mods/aquarium/pull-requests.js";

const space = (id, active, folder = "/src/" + id) => ({ id, active, folder, machine: null, tabs: [] });
const agent = (address, space, status, extra = {}) => ({ address, space, status, tab_index: 2, program: { name: "OpenCode" }, ...extra });
const term = (address, parent = null, state = "live", status = "idle") => ({ address, parent, state, status });

test("only active Space roots form the sorted rail; waiting stays visible", () => {
  const first = { ...space("a", true), tabs: [{ id: "task-box", named: true, name: "Triage" }] };
  const model = spaceModel([first, space("b", false)], [
    agent("waiting", "a", "idle", { tab: "task-box" }),
    agent("done", "a", "done", { pane_name: "\u001bChecked" }),
    agent("blocked", "a", "blocked"),
    agent("working", "a", "working"),
    agent("other", "b", "blocked"),
    agent("helper-pane", "a", "working"),
    agent("orphan", "a", "idle"),
  ], [
    term("helper-pane", "blocked"), term("orphan", "new-unknown-parent"),
    term("unrelated", "other"),
  ]);
  assert.deepEqual(model.roots.map((a) => [a.address, a.label]), [
    ["blocked", "OpenCode 2"], ["working", "OpenCode 2"], ["done", "Checked"], ["waiting", "Triage"],
  ]);
  assert.deepEqual(model.children, [{ address: "helper-pane", parent: "blocked", status: "working" }]);
  assert.equal(statusLabel("idle"), "Waiting");
  assert.equal(new Set(model.roots.map((a) => a.address)).size, 4);
  assert.equal(sameRoot(model, model.key, "blocked"), true);
  assert.equal(sameRoot(model, model.key, "other"), false);
  assert.equal(sameRoot(model, projectKey(space("a", true, "/src/moved")), "blocked"), false);
});

test("real helpers follow known native ancestors only, without ghosts, cycles or cross-Space trees", () => {
  const model = spaceModel([space("a", true), space("b", false)], [
    agent("root", "a", "working"), agent("nested-in-other-space", "b", "working"),
  ], [
    term("helper", "root", "live", "working"),
    term("grandchild", "helper", "live", "error"),
    term("closed", "root", "ended", "idle"),
    term("closed-child", "closed"),
    term("something-else", "unknown"),
    term("cycle1", "cycle2"), term("cycle2", "cycle1"),
    term("nested-in-other-space", "root"), term("nested-child", "nested-in-other-space"),
  ]);
  assert.deepEqual(model.children, [
    { address: "grandchild", parent: "root", status: "blocked" },
    { address: "helper", parent: "root", status: "working" },
  ]);
  assert.deepEqual(spaceModel([space("a", false)], [agent("root", "a", "idle")], []).roots, []);
});

const main = await readFile(new URL("../mods/aquarium/main.js", import.meta.url), "utf8");
const { background: water } = JSON.parse(await readFile(new URL("../themes/aquarium.json", import.meta.url), "utf8"));
const methodSource = main.replace(/^import .*;$/gm, "").replace("export default class Aquarium", "class Aquarium");

function fakeElement() {
  const node = { values: [], style: {} };
  const commands = new Proxy(node, {
    get(_obj, name) {
      if (name === "values") return node.values;
      if (name === "child") return (value) => { node.values.push(value); return commands; };
      if (name === "children") return (values) => { node.values.push(...values); return commands; };
      if (name === "when") return (condition, callback) => condition ? callback(commands) : commands;
      if (name === "id") return (id) => { node.id = id; return commands; };
      if (name === "nodeId") return node.id;
      if (name === "on_click") return (handler) => { node.click = handler; return commands; };
      if (name === "click") return node.click;
      if (name === "style") return node.style;
      if (name === "left" || name === "text_color") return (value) => { node.style[name] = value; return commands; };
      return () => commands;
    },
  });
  return commands;
}

function visibleText(node) {
  return typeof node === "string" ? [node] : (node?.values ?? []).flatMap(visibleText);
}

function findElement(node, id) {
  if (node?.nodeId === id) return node;
  for (const child of node?.values ?? []) {
    const found = findElement(child, id);
    if (found) return found;
  }
  return null;
}

function harness() {
  const state = { terms: [], panes: [], spaces: [space("a", true), space("b", false)], agents: [agent("alpha", "a", "idle"), agent("beta", "b", "idle")], prompts: [], run: [], notified: [], opened: [], pending: [] };
  let input = "";
  const Scope = vm.runInNewContext(methodSource + "\nAquarium", {
    View: class {},
    InputState: { new: () => ({ value: () => input, set_value: (s) => { input = s; }, on() {} }) },
    spaces: () => state.spaces, agents: () => state.agents, terminals: () => state.terms, panes: () => state.panes,
    theme: () => new Proxy({ background: water, working: "#00AACC" }, { get: (colors, key) => colors[key] ?? "#0A1234" }),
    div: fakeElement, h_flex: fakeElement, v_flex: fakeElement, Input: { new: fakeElement },
    hc: async (args) => { state.prompts.push(args); return { code: 0 }; },
    run: (name, args) => state.run.push({ name, args }),
    notify: (event) => state.notified.push(event),
    checking: () => false,
    exec: () => {},
    loadPullRequests: async (_exec, project) => new Promise((resolve) => state.pending.push({ project, resolve })),
    openPullRequest: async (_exec, pr) => { state.opened.push(pr); return true; },
    spaceModel, sameRoot, statusLabel, dockPullRequests, pullRequestStatus,
  });
  const app = new Scope();
  app.init(null, { timer: { every() {} } });
  const current = () => spaceModel(state.spaces, state.agents, state.terms, state.panes);
  const chooseSpace = (id) => { state.spaces = state.spaces.map((s) => ({ ...s, active: s.id === id })); };
  return { state, app, current, chooseSpace };
}

function pose(app, x, y) {
  const shark = app.sharks.get("alpha");
  shark.head = { x, y };
  shark.heading = 0;
  shark.phase = 0;
  shark.nodes = shark.nodes.map((_, i) => ({ x: x - i, y }));
}

function drawnTiles(app, predicate) {
  return findElement(app.render(), "water").values.filter((tile) => typeof tile?.style?.text_color === "string"
    && typeof tile.values[0] === "string" && predicate(tile.values[0], tile.style));
}

const biteTeeth = (app) => drawnTiles(app, (ch, style) => ch === "^" && style.text_color === "#fff1ee");
const channels = (hex) => hex.slice(1).match(/../g).map((rgb) => Number.parseInt(rgb, 16));
const redTiles = (app) => drawnTiles(app, (ch, style) => {
  if (ch === "^" || ch === "=") return false;
  const [red, green, blue] = channels(style.text_color);
  return red > Math.max(green, blue) + 8;
});
const brightestRed = (tiles) => Math.max(...tiles.map(({ style }) => channels(style.text_color)[0]));

test("only eating the pellet snaps the mouth and sends a prompt once", () => {
  const { state, app, current } = harness();
  pose(app, 35, 9);
  const model = current();
  app.input.set_value("Feed Alpha");
  app.feedFromInput();
  let now = 0;
  const tick = () => app.step(model, 0.083, now += 83);
  tick();
  assert.equal(biteTeeth(app).length, 0);
  assert.equal(redTiles(app).length, 0);
  assert.deepEqual(state.prompts, []);

  pose(app, 43, 9);
  for (let i = 0; i < 6; i++) tick();
  assert.deepEqual(state.prompts.map((args) => Array.from(args)), [["send", "alpha", "Feed Alpha"]]);
  assert.equal(biteTeeth(app).length, 2);
  const snap = redTiles(app);
  assert(snap.length >= 4);
  assert(snap.every(({ style }) => style.left > 39 * 14 && style.left < 49 * 14));

  pose(app, 62, 9);
  for (let i = 0; i < 3; i++) tick();
  assert.equal(biteTeeth(app).length, 0);
  const drift = redTiles(app);
  assert(drift.length > 0);
  assert(brightestRed(drift) < brightestRed(snap));
  for (let i = 0; i < 7; i++) tick();
  const tail = redTiles(app);
  assert(tail.length > 0, "the bite cloud should still be red after about 0.8s");
  assert(brightestRed(tail) < brightestRed(drift));
  assert(tail.every(({ style }) => style.left > 39 * 14 && style.left < 49 * 14));
  for (let i = 0; i < 6; i++) tick();
  assert.equal(redTiles(app).length, 0);
  assert.equal(state.prompts.length, 1);
});

test("the six-second feed fallback sends once without a phantom chomp", () => {
  const { state, app, current } = harness();
  pose(app, 55, 9);
  app.input.set_value("Fallback feed");
  app.feedFromInput();
  const model = current();
  for (let i = 1; i <= 80; i++) {
    pose(app, 20, 9);
    app.step(model, 0.083, 83 * i);
    if (i === 72) assert.deepEqual(state.prompts, []);
    if (i < 73) continue;
    assert.deepEqual(state.prompts.map((args) => Array.from(args)), [["send", "alpha", "Fallback feed"]]);
    assert.equal(biteTeeth(app).length, 0);
    assert.equal(redTiles(app).length, 0);
  }
});

test("rail and shark source opens only a live root in the selected Space", () => {
  const { state, app, current, chooseSpace } = harness();
  const key = current().key;
  app.select("beta", key);
  app.select("alpha", key);
  assert.equal(app.target, "alpha");
  assert.deepEqual(state.run.map((c) => c.name), ["layout.hide", "agent.focus", "layout.show", "pane.focus"]);
  chooseSpace("b");
  app.select("alpha", key);
  assert.equal(state.run.length, 4);
  app.syncSpace(current());
  assert.equal(app.target, null);
  assert.equal(app.sharks.has("beta"), true);
  assert.equal(app.sharks.has("alpha"), false);
});

test("queued feed cannot escape its Space and is kept as a draft", () => {
  const { state, app, current, chooseSpace } = harness();
  app.input.set_value("a prompt for Alpha");
  app.feedFromInput();
  assert.equal(app.pellets.length, 1);
  chooseSpace("b");
  app.send(app.pellets[0]);
  assert.deepEqual(state.prompts, []);
  app.syncSpace(current());
  assert.equal(app.pellets.length, 0);
  assert.equal(app.input.value(), "");
  assert.equal(state.notified.length, 1);
  chooseSpace("a");
  app.syncSpace(current());
  assert.equal(app.input.value(), "a prompt for Alpha");
  app.feedFromInput();
  app.send(app.pellets[0]);
  assert.deepEqual(Array.from(state.prompts[0]), ["send", "alpha", "a prompt for Alpha"]);
});

test("a delayed PR result or stale click cannot cross Spaces", async () => {
  const { state, app, current, chooseSpace } = harness();
  const old = current();
  const a = { number: 9, url: "https://github.com/a/test/pull/9" };
  const b = { number: 42, url: "https://github.com/b/test/pull/42" };
  app.refreshPullRequests(old, 100);
  assert.equal(state.pending[0].project.id, "a");
  chooseSpace("b");
  app.syncSpace(current());
  app.refreshPullRequests(current(), 200);
  state.pending[0].resolve({ state: "ready", items: [a] });
  state.pending[1].resolve({ state: "ready", items: [b] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(app.prState.items, [b]);
  app.openPr(old.key, a);
  app.openPr(current().key, a);
  app.openPr(current().key, b);
  assert.deepEqual(state.opened, [b]);
});

test("named tasks come only from native labels; retained tabs work without sharks", () => {
  const { state, app, current, chooseSpace } = harness();
  state.spaces[0].tabs = [{ id: "shell-a", name: "Project shell", named: true }];
  state.spaces[1].tabs = [{ id: "shell-b", name: "Other tools", named: true }];
  state.agents = [];
  app.syncSpace(current());
  let text = visibleText(app.render());
  assert(text.includes("Project shell"));
  assert(text.includes("No running agent sessions."));
  assert(!text.includes("Other tools"));
  assert.equal(app.sharks.size, 0);
  app.openTab("shell-b", current().key);
  assert.equal(app.exposedTab, null);
  app.openTab("shell-a", current().key);
  assert.equal(app.exposedTab, "shell-a");
  assert.deepEqual(state.run.slice(-3).map((call) => call.name), ["layout.hide", "tab.select", "layout.show"]);
  chooseSpace("b");
  app.syncSpace(current());
  assert.equal(app.exposedTab, null);
  text = visibleText(app.render());
  assert(!text.includes("Project shell"));
  assert(text.includes("Other tools"));

  state.agents = [agent("working-in-b", "b", "working", { title: "not task metadata" })];
  state.terms = [{ ...term("working-in-b"), labels: { task: "Gather open regressions" } }];
  app.syncSpace(current());
  text = visibleText(app.render());
  assert.equal(text.filter((label) => label === "Gather open regressions").length, 2);
  assert(!text.includes("not task metadata"));
});

test("scoped ended root metadata appears separately, never as a shark or live command", () => {
  const { state, app, current } = harness();
  state.spaces[0].tabs = [{ id: "notes", name: "Notes", named: true }];
  state.terms = [
    { ...term("exited-here", null, "exited"), program: { agent: true, name: "Codex" }, labels: { "herdr.space": "a", task: "Prior task" } },
    { ...term("exited-there", null, "exited"), program: { agent: true, name: "Other" }, labels: { "herdr.space": "b" } },
    { ...term("local-label-from-remote", null, "exited"), address: "remote/ended", program: { agent: true, name: "Remote" }, labels: { "herdr.space": "a" } },
    { ...term("retained", null, "exited"), program: { agent: true, name: "Claude" } },
    { ...term("child", "alpha", "exited"), program: { agent: true }, labels: { "herdr.space": "a" } },
    { ...term("background-shell", null, "exited"), program: { name: "shell" }, labels: { "herdr.space": "a" } },
  ];
  state.panes = [{ terminal: "retained", tab: "notes" }];
  app.syncSpace(current());
  const model = current();
  assert.deepEqual(model.ended.map((item) => item.address), ["exited-here", "retained"]);
  assert.equal(app.sharks.size, 1);
  assert(visibleText(app.render()).includes("Ended / history unavailable"));
  app.select("exited-here", model.key);
  assert.equal(state.run.length, 1);
  assert.equal(app.target, null);
});

test("one project boat toggles a sorted review dock without leaking to another Space", () => {
  const { state, app, current, chooseSpace } = harness();
  const a = current().key;
  const sample = [
    { number: 5, title: "Draft title", state: "draft" },
    { number: 8, title: "Review title", state: "review" },
    { number: 2, title: "Changes title", state: "changes" },
  ];
  app.prState = { state: "ready", items: sample };
  const closed = visibleText(app.render());
  assert.equal(closed.filter((line) => line === "3 PRs").length, 1);
  assert.equal(closed.includes("Changes title"), false);
  findElement(app.render(), "review-boat").click(null, { notify() {} });
  const open = visibleText(app.render());
  assert.deepEqual(open.filter((line) => line.endsWith(" title")), ["Changes title", "Review title", "Draft title"]);
  chooseSpace("b");
  app.toggleReviewDock(a); // stale event must not close Project A
  app.syncSpace(current());
  assert.equal(visibleText(app.render()).includes("3 PRs"), false);
  assert.equal(visibleText(app.render()).includes("Changes title"), false);
  chooseSpace("a");
  app.syncSpace(current());
  app.prState = { state: "ready", items: sample };
  assert.equal(visibleText(app.render()).includes("Changes title"), true);
  app.toggleReviewDock(a);
  assert.equal(visibleText(app.render()).includes("Changes title"), false);
  app.prState = { state: "ready", items: [] };
  assert.equal(visibleText(app.render()).includes("0 PRs"), false);
});
