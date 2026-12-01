const RANK = { blocked: 0, working: 1, done: 2, idle: 3 };
const TEXT = { blocked: "Needs you", working: "Working", done: "Done", idle: "Waiting" };
const safe = (value) => typeof value === "string"
  ? value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 70)
  : "";

export function projectKey(space) {
  return space ? JSON.stringify([space.id, space.machine ?? null, space.folder ?? ""]) : null;
}

export function statusLabel(status) {
  return TEXT[status] ?? "Status unknown";
}

export function spaceModel(spaces, agents, terminals, panes = []) {
  const space = spaces.find((item) => item.active) ?? null;
  const key = projectKey(space);
  if (!space) return { space, key, roots: [], children: [], retainedTabs: [], ended: [] };

  const tabs = new Map((space.tabs ?? []).map((tab) => [tab.id, tab]));
  const core = new Map(terminals.filter((terminal) => typeof terminal.address === "string")
    .map((terminal) => [terminal.address, terminal]));
  const retainedPane = new Map(panes.filter((pane) => pane.terminal && tabs.has(pane.tab))
    .map((pane) => [pane.terminal, pane.tab]));
  const inSpace = agents.filter((agent) => agent.space === space.id);
  const rootByAddress = new Map(inSpace.filter((agent) => !core.get(agent.address)?.parent)
    .map((agent) => {
      const tab = tabs.get(agent.tab);
      const name = safe(agent.pane_name) || (tab?.named ? safe(tab.name) : "")
        || [safe(agent.program?.name) || "Agent", Number.isFinite(agent.tab_index) ? agent.tab_index : ""].filter(Boolean).join(" ");
      return [agent.address, { ...agent, label: name, task: safe(core.get(agent.address)?.labels?.task) }];
    }));
  const roots = [...rootByAddress.values()].sort((a, b) =>
    (RANK[a.status] ?? 4) - (RANK[b.status] ?? 4) || (b.seq ?? 0) - (a.seq ?? 0)
    || a.address.localeCompare(b.address));

  const agentByAddress = new Map(agents.map((agent) => [agent.address, agent]));
  const children = [];
  for (const terminal of core.values()) {
    if (!terminal.parent || terminal.state !== "live") continue;
    const ownAgent = agentByAddress.get(terminal.address);
    if (ownAgent && ownAgent.space !== space.id) continue;
    const visited = new Set([terminal.address]);
    let parent = terminal.parent;
    while (parent && !visited.has(parent)) {
      visited.add(parent);
      const ancestorAgent = agentByAddress.get(parent);
      if (ancestorAgent && ancestorAgent.space !== space.id) break;
      if (rootByAddress.has(parent)) {
        const raw = ownAgent?.status ?? terminal.status;
        children.push({ address: terminal.address, parent, status: raw === "error" ? "blocked" : raw });
        break;
      }
      if (core.get(parent)?.state !== "live") break;
      parent = core.get(parent)?.parent;
    }
  }
  children.sort((a, b) => a.address.localeCompare(b.address));
  const rootTabs = new Set(roots.map((agent) => agent.tab));
  const retainedTabs = [...tabs.values()].filter((tab) => !rootTabs.has(tab.id))
    .map((tab) => ({ id: tab.id, label: safe(tab.name) || "Tab" }));
  const ended = [];
  for (const terminal of core.values()) {
    if (terminal.parent || rootByAddress.has(terminal.address)
      || !["exited", "ended", "dead", "finished"].includes(terminal.state)
      || !(terminal.program?.agent === true || terminal.report?.app)) continue;
    const address = terminal.address;
    const labels = terminal.labels ?? {};
    const expectedSpace = space.machine ? space.id.slice(space.machine.length + 1) : space.id;
    const machineMatch = space.machine ? address.startsWith(space.machine + "/") : !address.includes("/");
    if (!retainedPane.has(address) && !(machineMatch && labels["herdr.space"] === expectedSpace)) continue;
    const tab = tabs.get(retainedPane.get(address)
      ?? (space.machine ? `${space.machine}/${labels["herdr.tab"]}` : labels["herdr.tab"]));
    ended.push({ address, label: safe(terminal.name) || (tab?.named ? safe(tab.name) : "")
      || safe(terminal.program?.name) || "Agent", task: safe(labels.task) });
  }
  return { space, key, roots, children, retainedTabs, ended };
}

export function sameRoot(model, key, address) {
  return model.key !== null && model.key === key && model.roots.some((agent) => agent.address === address);
}
