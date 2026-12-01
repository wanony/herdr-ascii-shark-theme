// The tank, seen from above: every agent is a shark. Type a prompt and the tank's
// feeder flings it in as food; the target shark (the one you picked, else the first
// hungry one) chases it down, and the prompt goes to that agent when it's eaten.
// Prompts typed straight into an agent drop food too.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, theme, hc, notify, settings, window, run, checking } from "herdr";

const CELL = 14; // px, square tiles
const TICK = 83; // ms, about 12 fps
const NODES = 18;
const RAMP = ":;t%SX8#@";
const EDGE = ".',`";
const SEND_AFTER = 6000; // send anyway if the food isn't eaten by then (tank hidden, say)

// How each agent status swims: cells per second, turn rate, depth to settle at.
const SWIM = {
  idle: { speed: 2.4, turn: 1.2, z: 0.15 },
  working: { speed: 6.5, turn: 2.4, z: 0.6 },
  blocked: { speed: 1.6, turn: 2.0, z: 0.95 },
  done: { speed: 2.2, turn: 1.4, z: 0.85 },
  hunting: { speed: 9.5, turn: 3.6, z: 0.75 },
};

const hash = (...n) => {
  let h = 2166136261;
  for (const v of n) h = Math.imul(h ^ (v | 0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
};
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
// Blends colour a toward b; quantised to 1/64 steps and cached, since tiles ask for the same few shades every frame.
const mixCache = new Map();
const mix = (a, b, t) => {
  const q = Math.round(Math.min(1, Math.max(0, t)) * 64);
  const key = `${a}|${b}|${q}`;
  let c = mixCache.get(key);
  if (!c) {
    c = "#" + a.map((v, i) => Math.round(v + ((b[i] - v) * q) / 64).toString(16).padStart(2, "0")).join("");
    if (mixCache.size > 4096) mixCache.clear();
    mixCache.set(key, c);
  }
  return c;
};
const angleTo = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Body half-width along the spine, u = 0 at the nose, 1 at the tail.
const girth = (u) => Math.max(0.3, Math.sin(Math.PI * Math.pow(u, 0.55)));

function newShark(address, cols, rows) {
  const seed = [...address].reduce((h, c) => h * 31 + c.charCodeAt(0), 7);
  const head = { x: hash(seed, 1) * cols, y: hash(seed, 2) * rows };
  const heading = hash(seed, 3) * Math.PI * 2;
  return {
    address, seed, head, heading, z: 0.3, phase: 0,
    hammer: hash(seed, 4) < 0.35,
    nodes: Array.from({ length: NODES }, (_, i) => ({ x: head.x - Math.cos(heading) * i, y: head.y - Math.sin(heading) * i })),
    wander: { x: cols / 2, y: rows / 2 }, wanderAt: 0,
  };
}

export default class Aquarium extends View {
  init(_props, cx) {
    this.cols = 80;
    this.rows = 18;
    this.sharks = new Map();
    this.pellets = [];
    this.fish = Array.from({ length: 26 }, (_, i) => ({ x: hash(i, 9) * 80, y: hash(i, 8) * 18, vx: 2.5, vy: 0 }));
    this.prev = null; // address -> status, to spot prompts typed straight into an agent
    this.target = null; // the shark whose chat is open; typed prompts go to it
    if (!checking()) run("layout.hide", { id: "chat" });
    this.seq = 0;
    this.last = Date.now();
    this.input = InputState.new({ placeholder: "drop a prompt in the tank\u2026" });
    this.input.on("submit", (_e, cx) => { this.feedFromInput(); cx.notify(); });
    cx.timer.every(TICK, (cx) => {
      const now = Date.now();
      const dt = Math.min(0.25, (now - this.last) / 1000);
      this.last = now;
      if (window() && !window().visible) return;
      this.step(dt, now);
      cx.notify();
    });
  }

  // Opens that shark's chat beside the tank, or closes it (null, or the open one again).
  select(address) {
    this.target = address === this.target ? null : address;
    if (!this.target) return run("layout.hide", { id: "chat" });
    run("agent.focus", { terminal: this.target });
    run("layout.show", { id: "chat" });
    run("pane.focus", { terminal: this.target });
  }

  // The shark under a click on the water, if any.
  sharkAt(e) {
    if (!e.local_position) return null;
    const zoom = Number(settings().zoom) || 1;
    const p = { x: e.local_position.x / zoom / CELL, y: e.local_position.y / zoom / CELL };
    let hit = null, best = Infinity;
    for (const s of this.sharks.values()) {
      const d = Math.min(...s.nodes.map((n) => dist(n, p)));
      if (d < 2.5 + 1.3 * s.z && d < best) { best = d; hit = s.address; }
    }
    return hit;
  }

  feedFromInput() {
    const text = this.input.value().trim();
    const list = agents();
    const shark = list.find((a) => a.address === this.target)
      ?? list.find((a) => a.status === "idle" || a.status === "done")
      ?? list[0];
    if (!text || !shark) return;
    this.input.set_value("");
    this.drop(shark.address, text);
  }

  // The feeder flings a pellet a little ahead of the shark it's meant for.
  drop(address, text) {
    const s = this.sharks.get(address);
    const ahead = s ? { x: s.head.x + Math.cos(s.heading) * 9, y: s.head.y + Math.sin(s.heading) * 9 } : { x: this.cols / 2, y: this.rows / 2 };
    const at = { x: Math.min(this.cols - 3, Math.max(2, ahead.x)), y: Math.min(this.rows - 2, Math.max(2, ahead.y)) };
    this.pellets.push({ id: ++this.seq, address, text, stage: "fly", t: 0, age: 0, from: { x: this.cols / 2, y: 0 }, at, sent: !text });
  }

  send(p) {
    if (p.sent) return;
    p.sent = true;
    hc(["send", p.address, p.text]).then((r) => {
      if (r.code) notify({ title: `${p.address} didn't take the food`, body: r.stderr.trim(), level: "warning" });
    });
  }

  step(dt, now) {
    const list = agents();
    const live = new Set(list.map((a) => a.address));
    for (const a of list) if (!this.sharks.has(a.address)) this.sharks.set(a.address, newShark(a.address, this.cols, this.rows));
    for (const k of [...this.sharks.keys()]) if (!live.has(k)) this.sharks.delete(k);
    if (this.target && !live.has(this.target)) this.select(null);

    if (this.prev) {
      for (const a of list) {
        const before = this.prev[a.address];
        const fed = this.pellets.some((p) => p.address === a.address && p.stage !== "eaten");
        if (before && before !== "working" && a.status === "working" && !fed) this.drop(a.address, "");
      }
    }
    this.prev = Object.fromEntries(list.map((a) => [a.address, a.status]));

    for (const p of this.pellets) {
      p.t += dt;
      p.age += dt * 1000;
      if (p.stage === "fly" && p.t > 0.5) { p.stage = "splash"; p.t = 0; }
      else if (p.stage === "splash" && p.t > 0.45) { p.stage = "sink"; p.t = 0; }
      if (p.age > SEND_AFTER) this.send(p);
    }
    this.pellets = this.pellets.filter((p) => !(p.stage === "eaten" && p.t > 0.5) && p.age < 15000);

    for (const a of list) this.swim(this.sharks.get(a.address), a.status, dt, now);
    this.school(dt);
  }

  swim(s, status, dt, now) {
    const food = this.pellets.find((p) => p.address === s.address && (p.stage === "sink" || p.stage === "splash"));
    const mode = food ? "hunting" : status;
    const cfg = SWIM[mode] ?? SWIM.idle;
    const { cols, rows } = this;

    let goal;
    if (food) goal = food.at;
    else if (status === "blocked") goal = { x: s.head.x < cols / 2 ? 2 : cols - 3, y: rows / 2 + Math.sin(now / 400) * 1.5 };
    else if (status === "done") goal = { x: cols / 2 + Math.cos(now / 3000 + s.seed) * cols * 0.3, y: rows / 2 + Math.sin(now / 3000 + s.seed) * rows * 0.3 };
    else {
      if (dist(s.head, s.wander) < 3 || now > s.wanderAt) {
        s.wander = { x: 3 + Math.random() * (cols - 6), y: 2 + Math.random() * (rows - 4) };
        s.wanderAt = now + 4000 + Math.random() * 5000;
      }
      goal = s.wander;
    }

    const turn = wrapAngle(angleTo(s.head, goal) - s.heading);
    s.heading += Math.max(-cfg.turn * dt, Math.min(cfg.turn * dt, turn));
    const speed = cfg.speed * (status === "blocked" && dist(s.head, goal) < 2 ? 0.2 : 1);
    s.head.x += Math.cos(s.heading) * speed * dt;
    s.head.y += Math.sin(s.heading) * speed * dt;
    s.phase += dt * (2 + speed * 1.2);
    s.z += (cfg.z + Math.sin(now / 1700 + s.seed) * 0.08 - s.z) * Math.min(1, dt * 0.9);

    const seg = 0.95 + 0.4 * s.z;
    s.nodes[0] = { ...s.head };
    for (let i = 1; i < NODES; i++) {
      const a = s.nodes[i - 1], b = s.nodes[i];
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      if (d > seg) s.nodes[i] = { x: a.x + ((b.x - a.x) / d) * seg, y: a.y + ((b.y - a.y) / d) * seg };
    }

    if (food && dist(s.head, food.at) < 1.6) {
      food.stage = "eaten";
      food.t = 0;
      this.send(food);
    }
  }

  // Baitfish drift as a loose school and scatter from shark heads.
  school(dt) {
    const drift = { x: Math.cos(Date.now() / 9000) * 2.2, y: Math.sin(Date.now() / 7000) * 0.8 };
    for (const f of this.fish) {
      f.vx += (drift.x - f.vx) * dt * 0.6;
      f.vy += (drift.y - f.vy) * dt * 0.6;
      for (const s of this.sharks.values()) {
        const d = dist(f, s.head);
        if (d < 6) { f.vx += ((f.x - s.head.x) / d) * 14 * dt; f.vy += ((f.y - s.head.y) / d) * 14 * dt; }
      }
      f.x = (f.x + f.vx * dt + this.cols) % this.cols;
      f.y = (f.y + f.vy * dt + this.rows) % this.rows;
    }
  }

  // Every occupied cell: { bg, fg, ch, z }. The nearest thing (highest z) wins a cell.
  paint(list) {
    const t = theme();
    const bg = rgb(t.background);
    const { cols, rows } = this;
    const cells = new Map();
    const put = (x, y, z, cell) => {
      x = Math.floor(x); y = Math.floor(y);
      if (x < 0 || y < 0 || x >= cols || y >= rows) return;
      const k = y * cols + x;
      const old = cells.get(k);
      if (!old || old.z < z) cells.set(k, { ...cell, z, x, y });
    };
    const flecks = [t.ansi4, t.ansi5, t.ansi6].map(rgb);
    const dim = rgb(t.foreground);

    for (const f of this.fish) put(f.x, f.y, -0.5, { fg: mix(bg, dim, 0.32), ch: "-" });

    for (const a of list) {
      const s = this.sharks.get(a.address);
      if (!s) continue;
      const tint = rgb(t[a.status] ?? t.foreground);
      const k = 0.4 + 0.6 * s.z;
      const R = 1.9 + 1.3 * s.z;
      // Wagging spine: lateral wave that grows toward the tail.
      const pts = s.nodes.map((n, i) => {
        const u = i / (NODES - 1);
        const nx = s.nodes[Math.min(i + 1, NODES - 1)], pv = s.nodes[Math.max(i - 1, 0)];
        const ang = Math.atan2(nx.y - pv.y, nx.x - pv.x);
        const w = Math.sin(s.phase - u * 5) * 0.55 * Math.pow(u, 1.4);
        return { x: n.x - Math.sin(ang) * w, y: n.y + Math.cos(ang) * w, nx: -Math.sin(ang), ny: Math.cos(ang) };
      });
      const caps = []; // fins and hammer: [ax, ay, bx, by, r]
      const at = (u) => pts[Math.round(u * (NODES - 1))];
      for (const side of [1, -1]) {
        const p = at(0.3), q = at(0.45), tl = at(1), tb = at(0.88);
        caps.push([p.x, p.y, q.x + q.nx * side * (R + 1.6), q.y + q.ny * side * (R + 1.6), 0.55]);
        caps.push([tb.x, tb.y, tl.x + tl.nx * side * 2.2 - (tb.x - tl.x), tl.y + tl.ny * side * 2.2 - (tb.y - tl.y), 0.5]);
        if (s.hammer) { const h = at(0.04); caps.push([h.x, h.y, h.x + h.nx * side * (R + 1.4), h.y + h.ny * side * (R + 1.4), 0.6]); }
      }
      // Stamp each segment and fin over its own small box into a grid around the shark,
      // keeping the strongest shade per cell (0 = water, 1 = spine).
      const x0 = Math.floor(Math.min(...pts.map((p) => p.x)) - R - 4), y0 = Math.floor(Math.min(...pts.map((p) => p.y)) - R - 4);
      const gw = Math.ceil(Math.max(...pts.map((p) => p.x)) + R + 4) - x0, gh = Math.ceil(Math.max(...pts.map((p) => p.y)) + R + 4) - y0;
      const shade = new Float32Array(gw * gh), nodeAt = new Int8Array(gw * gh), sideAt = new Int8Array(gw * gh);
      const stamp = (ax, ay, bx, by, rA, rB, i, flat) => {
        const vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy || 1, rm = Math.max(rA, rB) + 0.5;
        const gx0 = Math.max(0, Math.floor(Math.min(ax, bx) - rm) - x0), gx1 = Math.min(gw - 1, Math.ceil(Math.max(ax, bx) + rm) - x0);
        const gy0 = Math.max(0, Math.floor(Math.min(ay, by) - rm) - y0), gy1 = Math.min(gh - 1, Math.ceil(Math.max(ay, by) + rm) - y0);
        for (let gy = gy0; gy <= gy1; gy++) {
          for (let gx = gx0; gx <= gx1; gx++) {
            const cx = gx + x0 + 0.5 - ax, cy = gy + y0 + 0.5 - ay;
            const h = Math.max(0, Math.min(1, (cx * vx + cy * vy) / L));
            const dx = cx - vx * h, dy = cy - vy * h, r = rA + (rB - rA) * h;
            const d2 = dx * dx + dy * dy;
            if (d2 >= r * r) continue;
            const v = flat ?? 1 - Math.sqrt(d2) / r, g = gy * gw + gx;
            if (v > shade[g]) { shade[g] = v; nodeAt[g] = i; sideAt[g] = cx * vy - cy * vx > 0 ? 1 : -1; }
          }
        }
      };
      for (let i = 0; i < NODES - 1; i++) {
        stamp(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, R * girth(i / (NODES - 1)), R * girth((i + 1) / (NODES - 1)), i);
      }
      for (const [ax, ay, bx, by, r] of caps) stamp(ax, ay, bx, by, r + 0.35, r + 0.35, 0, 0.22);
      for (let g = 0; g < shade.length; g++) {
        const best = shade[g];
        if (best <= 0) continue;
        const x = (g % gw) + x0, y = Math.floor(g / gw) + y0, node = nodeAt[g];
        const fleck = hash(s.seed, node, sideAt[g] * 3 + Math.round(best * 3)) < 0.08;
        const lvl = Math.round(best * 12) / 12;
        const tile = fleck ? mix(bg, flecks[node % 3], 0.5 * k) : mix(bg, tint, (0.2 + 0.5 * lvl) * k);
        const ch = best < 0.15 ? EDGE[(node + x) % EDGE.length] : RAMP[Math.min(RAMP.length - 1, Math.floor(best * RAMP.length))];
        put(x, y, s.z + 1, { bg: tile, fg: mix(bg, tint, 0.55 + 0.45 * lvl * k), ch });
        // Its shadow on the sand, further off the nearer it swims to the surface.
        if (s.z > 0.3) put(x + 1 + s.z * 1.5, y + 1 + s.z, -1, { bg: mix(bg, [0, 0, 0], 0.35 * s.z) });
      }
      for (const side of [1, -1]) {
        const e = pts[1];
        put(e.x + e.nx * side * R * 0.55, e.y + e.ny * side * R * 0.55, s.z + 1.1, { bg: mix(bg, tint, 0.55 * k), fg: "#ffffff", ch: "o" });
      }
    }

    const warm = rgb(t.done);
    const accent = rgb(t.accent);
    const feeding = this.pellets.some((p) => p.stage === "fly");
    [-1, 0, 1].forEach((dx, i) => put(cols / 2 + dx, 0, 9, { bg: mix(bg, accent, feeding ? 0.55 : 0.25), fg: mix(bg, accent, 1), ch: "[\u2261]"[i] }));
    for (const p of this.pellets) {
      if (p.stage === "fly") {
        const h = Math.min(1, p.t / 0.5);
        const x = p.from.x + (p.at.x - p.from.x) * h, y = p.from.y + (p.at.y - p.from.y) * h;
        put(x + 1, y + 1, -0.8, { bg: mix(bg, [0, 0, 0], 0.4) });
        put(x, y, 8, { fg: mix(bg, warm, 1), ch: "\u2022" });
      } else if (p.stage === "splash") {
        const r = 0.6 + p.t * 6;
        for (let a = 0; a < Math.PI * 2; a += 0.35) put(p.at.x + Math.cos(a) * r, p.at.y + Math.sin(a) * r * 0.9, 6, { fg: mix(bg, accent, 1 - p.t * 1.8), ch: "\u00b0" });
        put(p.at.x, p.at.y, 7, { fg: mix(bg, warm, 1), ch: "\u2022" });
      } else if (p.stage === "sink") {
        put(p.at.x, p.at.y, 0.9, { bg: mix(bg, warm, 0.2), fg: mix(bg, warm, 1 - Math.min(0.6, p.t / 8)), ch: "\u2022" });
      } else if (p.stage === "eaten") {
        for (let i = 0; i < 6; i++) put(p.at.x + Math.cos(i) * p.t * 6, p.at.y + Math.sin(i) * p.t * 4, 7, { fg: mix(bg, warm, 1 - p.t * 2), ch: "*" });
      }
    }
    return [...cells.values()];
  }

  render() {
    const t = theme();
    const list = agents();
    const cells = this.paint(list);
    const tile = (c) => h_flex().absolute().left(c.x * CELL).top(c.y * CELL).w(CELL - 1).h(CELL - 1).rounded(3).justify_center()
      .when(Boolean(c.bg), (el) => el.bg(c.bg)).when(Boolean(c.ch), (el) => el.text_color(c.fg).child(c.ch));

    const labels = list.map((a) => {
      const s = this.sharks.get(a.address);
      if (!s) return null;
      const top = Math.min(...s.nodes.map((n) => n.y)) - (2.6 + 1.3 * s.z);
      const x = Math.min(this.cols - 10, Math.max(0, s.head.x - 2)), y = top < 0 ? Math.max(...s.nodes.map((n) => n.y)) + 3 : top;
      return div().absolute().left(x * CELL).top(y * CELL).text_size(11).text_color(t[a.status] ?? t.foreground).whitespace_nowrap()
        .child(`${a.pane_name ?? a.program?.name ?? a.address} \u00b7 ${a.status}`);
    }).filter(Boolean);
    const foodLabels = this.pellets.filter((p) => p.text && p.stage !== "eaten").map((p) =>
      div().absolute().left(Math.min(this.cols - 12, p.at.x + 1) * CELL).top((p.at.y + 0.8) * CELL).text_size(10.5).text_color(t.done).whitespace_nowrap()
        .child(p.text.length > 32 ? p.text.slice(0, 31) + "\u2026" : p.text));

    const chips = list.map((a) => {
      const picked = this.target === a.address;
      return h_flex().id(`chip-${a.address}`).h(20).px(8).gap(6).items_center().rounded(10).cursor_pointer().text_size(11.5)
        .border_1().border_color(picked ? t[a.status] ?? t.accent : t.border).when(picked, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.select(a.address); cx.notify(); })
        .child(div().w(7).h(7).rounded(4).bg(t[a.status] ?? t.foreground))
        .child(div().text_color(t.foreground).child(`${a.address} \u00b7 ${a.status}`));
    });

    const tank = div().id("water").relative().cursor_pointer()
      .on_mouse_down("left", (e, cx) => { this.select(this.sharkAt(e)); cx.notify(); }).flex_1().min_h(0).overflow_hidden().font_family("JetBrains Mono").text_size(10.5)
      .on_size_change((size, cx) => {
        const zoom = Number(settings().zoom) || 1;
        const cols = Math.max(20, Math.floor(size.width / zoom / CELL)), rows = Math.max(8, Math.floor(size.height / zoom / CELL));
        if (cols !== this.cols || rows !== this.rows) { this.cols = cols; this.rows = rows; cx.notify(); }
      })
      .children(cells.map(tile))
      .children(labels)
      .children(foodLabels)
      .when(!list.length, (el) => el.child(div().absolute().left(16).top(16).text_size(12).text_color(t.dim).child("The tank is empty. Start an agent and a shark swims in.")));

    return v_flex().id("aquarium").size_full().bg(t.background).text_color(t.foreground)
      .child(h_flex().h(30).px(12).gap(8).items_center()
        .child(div().font_family("JetBrains Mono").text_size(13).text_color(t.accent).child("\u224b\u224b the tank \u224b\u224b"))
        .children(chips))
      .child(tank)
      .child(h_flex().h(40).px(10).gap(8).items_center().border_t_1().border_color(t.border)
        .child(div().font_family("JetBrains Mono").text_size(13).text_color(t.accent).child("feed \u25b8"))
        .child(Input.new(this.input).flex_1().h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.surface).text_size(12.5))
        .child(div().text_size(11.5).text_color(t.dim).child(`\u2192 ${this.target ?? "next hungry shark"}`)));
  }
}
