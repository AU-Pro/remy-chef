// Delivery contract shared by the file-format and production HTTP checks.
const table = ["back", "wine", "plate", "menu", "ink-line", "pencil"]
export const headerLayers = {
  tabletop: table.map((layer) => `scenes/header/table/${layer}.png`),
  kitchen: ["scenes/header/table/back.png", "scenes/header/kitchen/stew.png"],
}
// Retain the original kitchen sheets in the public file contract.
const pairedSheets = { table, kitchen: ["back", "stove", "pot", "flame", "lid", "front"] }
export const uiIcons = ["menu-canvas", "kitchen-board", "scratchpad", "mini-map", "theme-sun", "theme-moon", "dock-switch", "workbench-settings", "new-task", "fridge", "send-t3", "locate", "more", "paint-brush"]
export const nodeKinds = ["idea", "proposal", "requirement", "task", "note"]
export const boardStages = ["clarify", "plan", "review_plan", "coding", "review", "testing", "human_accept", "completed"]
export const artAssets = [
  ["brand/remy-icon.png", 512, 512], ["brand/remy-icon-64.png", 64, 64], ["brand/remy-icon-128.png", 128, 128],
  ["brand/remy-favicon.png", 64, 64], ["brand/favicon-16.png", 16, 16], ["brand/favicon-32.png", 32, 32],
  ["brand/apple-touch-icon.png", 180, 180], ["brand/remy-mascot.png", 768, 1152], ["brand/remy-mascot-384.png", 384, 576],
  ...["recipe-remy", "recipe-remy-ideas"].flatMap((name) => [
    [`brand/${name}.png`, 216, 144], [`brand/${name}@2x.png`, 432, 288],
  ]),
  ["cursors/pencil.png", 32, 32], ["cursors/pencil@2x.png", 64, 64], ["scenes/fx/steam-puff.png", 96, 96],
  ["scenes/header/kitchen/stew.png", 520, 350],
  ...Object.entries(pairedSheets).flatMap(([scene, layers]) => layers.flatMap((layer) => [
    [`scenes/header/${scene}/${layer}-304.png`, 304, 168], [`scenes/header/${scene}/${layer}.png`, 608, 336],
  ])),
  ...[...uiIcons.map((name) => "ui/" + name), ...nodeKinds.map((name) => "kind/kind-" + name)].flatMap(
    (path) => [24, 48].map((size) => [`icons/${path}-${size}.png`, size, size])),
  ["icons/kind/task-flame-sprite-48.png", 48, 24], ["icons/kind/task-flame-sprite-96.png", 96, 48],
  ...boardStages.flatMap((stage) => [
    [`scenes/stage/${stage}.png`, 100, 100], [`scenes/stage/${stage}@2x.png`, 150, 150],
  ]),
]
