// Run: node ludo/logic.test.js
const assert = require("assert");
const L = require("./logic");
let passed = 0;
function t(name, fn) { fn(); passed++; console.log("ok -", name); }
const seq = (arr) => { let i = 0; return () => arr[i++ % arr.length]; };

t("leave base only on six", () => {
  const g = L.createGame(["red", "green"]);
  let ev = L.rollDice(g, seq([5]));
  assert.strictEqual(ev.type, "no_move");
  assert.strictEqual(g.turn, 1);
  L.rollDice(g, seq([6])); // green
  ev = L.movePawn(g, 0);
  assert.strictEqual(ev.to, 0);
  assert.strictEqual(g.turn, 1, "six = extra turn");
});

t("capture sends opponent home, extra turn", () => {
  const g = L.createGame(["red", "green"]);
  g.players[0].pawns = [11, -1, -1, -1]; // red global 11
  g.players[1].pawns = [1, -1, -1, -1]; // green global 14
  L.rollDice(g, seq([3]));
  const ev = L.movePawn(g, 0); // red -> 14 captures green
  assert.strictEqual(ev.captured.length, 1);
  assert.strictEqual(g.players[1].pawns[0], -1);
  assert.strictEqual(g.turn, 0, "capture = extra turn");
});

t("safe cell no capture", () => {
  const g = L.createGame(["red", "green"]);
  g.players[0].pawns = [5, -1, -1, -1];
  g.players[1].pawns = [47, -1, -1, -1]; // green global (13+47)%52=8 safe star
  L.rollDice(g, seq([3])); // red -> 8
  const ev = L.movePawn(g, 0);
  assert.strictEqual(ev.captured.length, 0);
  assert.strictEqual(g.players[1].pawns[0], 47);
});

t("exact roll to finish", () => {
  const g = L.createGame(["red", "green"]);
  g.players[0].pawns = [54, 56, 56, 56];
  let ev = L.rollDice(g, seq([3])); // 54+3>56 no move
  assert.strictEqual(ev.type, "no_move");
  g.turn = 0; g.phase = "roll";
  L.rollDice(g, seq([2]));
  ev = L.movePawn(g, 0);
  assert.strictEqual(ev.playerFinished, true);
  assert.strictEqual(ev.rank, 1);
  assert.strictEqual(g.over, true);
  assert.strictEqual(g.players[1].rank, 2);
});

t("three consecutive sixes cancel", () => {
  const g = L.createGame(["red", "green"]);
  g.players[0].pawns = [0, -1, -1, -1];
  const rng = seq([6, 6, 6]);
  L.rollDice(g, rng); L.movePawn(g, 0);
  L.rollDice(g, rng); L.movePawn(g, 0);
  const ev = L.rollDice(g, rng);
  assert.strictEqual(ev.type, "three_sixes");
  assert.strictEqual(g.turn, 1);
});

t("home column entry", () => {
  const g = L.createGame(["red", "green"]);
  g.players[0].pawns = [50, -1, -1, -1];
  L.rollDice(g, seq([1]));
  const ev = L.movePawn(g, 0);
  assert.strictEqual(ev.to, 51);
  assert.strictEqual(L.globalCell("red", 51), -1);
});

t("illegal move rejected", () => {
  const g = L.createGame(["red", "green"]);
  L.rollDice(g, seq([6]));
  assert.strictEqual(L.movePawn(g, 9).error, "illegal_move");
});

t("bot prefers capture", () => {
  const g = L.createGame(["red", "green"]);
  g.players[0].pawns = [11, 20, -1, -1];
  g.players[1].pawns = [1, -1, -1, -1];
  assert.strictEqual(L.botChoose(g, 0, 3), 0);
});

t("easy bot mostly random, hard bot captures", () => {
  const g = L.createGame(["red", "green"]);
  g.players[0].pawns = [11, 20, -1, -1];
  g.players[1].pawns = [1, -1, -1, -1];
  // rand pehle 0.1 (<0.72 random), fir index ke liye 0.99 -> aakhri move
  const vals = [0.1, 0.99]; let i = 0;
  assert.strictEqual(L.botChoose(g, 0, 3, "easy", () => vals[i++]), 1, "random chaal, capture miss");
  assert.strictEqual(L.botChoose(g, 0, 3, "hard", () => 0), 0, "tez capture karega");
  assert.strictEqual(L.botChoose(g, 0, 3, "normal", () => 0), 0);
});

t("hard bot prefers safe cells and escapes danger", () => {
  const g = L.createGame(["red", "green"]);
  // red pawn0: 5 -> 8 (safe star); pawn1: 20 -> 23 (khatra: green global 20 peeche)
  g.players[0].pawns = [5, 20, -1, -1];
  g.players[1].pawns = [7, -1, -1, -1]; // green global 20
  assert.strictEqual(L.botChoose(g, 0, 3, "hard", () => 0), 0, "safe cell jeetega");
  // khatre wala pawn: red 20 par green peeche hai, dusra pawn base me hai (dice 3, base nahi khulta)
  const g2 = L.createGame(["red", "green"]);
  g2.players[0].pawns = [20, 30, -1, -1];
  g2.players[1].pawns = [4, -1, -1, -1]; // green global 17, red pawn0 (20) khatre me
  assert.strictEqual(L.botChoose(g2, 0, 3, "hard", () => 0), 0, "khatre se bhagega");
});

t("difficulty names normalize", () => {
  assert.strictEqual(L.normalizeDifficulty("aasan"), "easy");
  assert.strictEqual(L.normalizeDifficulty("TEZ"), "hard");
  assert.strictEqual(L.normalizeDifficulty("kuchbhi"), "normal");
  assert.strictEqual(L.normalizeDifficulty(undefined), "normal");
});

t("forfeit ends 2p game", () => {
  const g = L.createGame(["red", "green"]);
  L.forfeit(g, 1);
  assert.strictEqual(g.over, true);
  assert.strictEqual(g.players[0].rank, 1);
});

console.log(`\n${passed} tests passed`);
