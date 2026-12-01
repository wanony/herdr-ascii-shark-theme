# Aquarium

Your agents swim as ASCII sharks in a top-down tank that fills the work area. Each shark is a mosaic of tinted square tiles carrying a density ramp of glyphs, with a curving spine, a wagging tail, fins, eyes and a shadow on the sand. The tank is the orchestrator. Type a prompt and its feeder flings it in as food, the target shark hunts it down, and the prompt goes to that agent when it's eaten. Chats stay hidden until you click a shark.

![Aquarium](preview.png)

## What you see

- **Left:** Herdr's sidebar (spaces, agents) as in `main`, 268px.
- **Top:** the tab bar, 42px.
- **Work area:** the tank, filling the space, with 10px radius and a 1px `border` outline.
  - Header, 30px: `≋≋ the tank ≋≋` in JetBrains Mono 13 `accent`, then one pill per agent (`t3 · working`) with a 7px status dot.
  - Water: the theme `background`, divided into 14px square cells. Tiles are 13px squares with a 3px radius, glyphs in JetBrains Mono 10.5.
  - Feeder: `[≡]` tiles at the top centre, brighter while a pellet is in flight.
  - Baitfish: about 26 dim `-` glyphs drifting as a school.
  - Feed row, 40px: `feed ▸`, a text input, and `→ <target>` (or `next hungry shark`).
- **Chat panel:** hidden by default. When open it sits right of the tank, 720px (360 to 1400), 10px radius, `border` outline turning `accent` on focus, showing the selected agent's live terminal.
- **Bottom:** the status bar, 28px.
- **Theme:** deep water, background `#041c26`, canvas `#021219`, chrome `#03161e`, accent `#5ee0d6`. Status colours: working `#5ee0d6`, blocked `#ff7a6b`, done `#f2d17a`, idle `#4f8a9a`.

## How it behaves

- **One shark per agent**, tinted by status. A name label (`Claude Code · working`) floats above it.
- **Depth:** each shark has a depth from 0 (deep) to 1 (surface). Nearer sharks are larger (half-width 1.9 to 3.2 cells) and brighter, cast a shadow further down-right, and draw over deeper ones.
- **Status sets the swimming:**
  - idle cruises slowly in the deep (2.4 cells/s, depth 0.15)
  - working swims fast and wide (6.5, depth 0.6)
  - blocked surfaces and noses against the nearest side glass (1.6, depth 0.95)
  - done circles near the surface (2.2, depth 0.85)
  - a shark chasing food sprints (9.5, depth 0.75)
- **Feeding:** Enter in the feed box picks the open shark, else the first idle or done one, else the first agent. A `•` pellet flies 0.5s from the feeder to a point 9 cells ahead of that shark, splashes in a `°` ring (0.45s), then sinks. The shark hunts it, and when its head comes within 1.6 cells the pellet bursts into `*` crumbs and the prompt goes to the agent with `hc send`. If it isn't eaten within 6s it is sent anyway. The prompt text trails the pellet in `done` colour.
- **Prompts typed straight into an agent** drop an empty pellet too, whenever an agent goes to `working` from any other status.
- **Clicking:** click a shark (or its pill) to open its chat beside the tank, focus that agent, and make it the feed target. Click it again, or click empty water, to close. If the agent exits, its chat closes.
- **Baitfish** scatter from any shark head within 6 cells.
- **Pausing:** the tank redraws about 12 times a second and pauses while the window is minimised.

## Built from

- `layouts/aquarium.json`: a copy of the shipped `main` layout with root `"theme": "aquarium"`. Inside `work-body`:
  - a `tank` block (`{ "mod": "aquarium" }`, weight 1, min 320)
  - a `chat` block (`{ "agent": "focused" }`, hidden)
  - the original `main` tab block, hidden
  - the original `panel`, hidden
- `themes/aquarium.json`: background, foreground, selection, cursor, 16 ANSI colours, and `colors` overrides for canvas, chrome, accent and the four status colours.
- `mods/aquarium/main.js`: a single view.
  - State: a `Map` of sharks keyed by agent address (head, heading, 18 spine nodes, depth, wag phase, wander goal), a list of pellets (stage `fly`, `splash`, `sink`, `eaten`), and the baitfish.
  - `cx.timer.every(83)` steps the simulation and calls `cx.notify()`.
  - Each frame rasterises into a cell map in which the highest depth wins each cell. Each spine segment is stamped as a tapered capsule over its own small box into a typed grid. Shade is 1 at the spine and 0 at the edge, and picks a glyph from `:;t%SX8#@` (edges `.',` and a backtick). Fins and the hammerhead bar are flat capsules at shade 0.22. About 8% of tiles are blue, purple or teal flecks, hashed by body position so they stay put. Every occupied cell is one absolutely positioned tile `div`.
  - herdr calls: `agents()`, `theme()`, `settings().zoom`, `window()?.visible`, `hc(["send", address, text])`, `notify`, and `run("agent.focus" | "layout.show" | "layout.hide" | "pane.focus")`.
- `mods/aquarium/mod.json`: `place: none`, plus a palette entry "Open the tank" (`tab.new` with the mod) for other layouts.

## Watch out

- **Don't animate with `.frames()`.** Its clock is global, with an origin a mod can't read (measured 4 to 5 frames off `Date.now()`), so pre-rendered loops can't tell you where a shark is. Feeding and labels need a JS-driven simulation.
- **`line_height(n)` is a multiplier, not pixels.** `line_height(15)` makes rows about 15 lines tall.
- **Never call `cx.notify()` inside `render`.** Spot status changes in the timer step instead.
- **Raster cost:** testing every cell against every segment cost about 30% of a core. Per-segment stamping into a typed grid, plus a cached colour blend, is about 5.7 times faster (0.8ms against 4.6ms per frame in V8 with four sharks).
- **Keep `main.js` pure ASCII** (glyphs as `\u` escapes). Windows PowerShell 5.1 rewrites UTF-8 as ANSI and mangles every symbol.
- **Mouse positions are window pixels.** Divide by `settings().zoom` before converting to cells.
- **Plain shells are hidden** in this layout because the tab block is hidden. Switch layouts (`ctrl-shift-l`) to reach them.
- **Sharks only spawn in the timer step**, so a tank that loads while the window is minimised stays empty until the window is shown.

## Done when

- `herdr-app check mods/aquarium` passes and `herdr-app status` lists no errors.
- With one agent running, a tiled shark curves and wags across the tank, and two screenshots half a second apart differ.
- An agent waiting on a prompt shows a coral shark against the side glass, and an agent that finished shows a yellow one.
- Typing a prompt and pressing Enter shows pellet, splash and chase, then crumbs, and the agent receives the prompt.
- Clicking a shark opens its terminal beside the tank and typing goes into it. Clicking the shark again, or water, closes it.
