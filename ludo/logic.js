// Ludo Humans — pure game logic (server-authoritative, unit-testable)
// Pawn progress: -1 = base, 0..50 = main track (0 = own start cell),
// 51..55 = home column, 56 = finished (exact roll required).
const COLORS = ["red", "green", "yellow", "blue"];
const START_OFFSET = { red: 0, green: 13, yellow: 26, blue: 39 };
const SAFE_CELLS = new Set([0, 8, 13, 21, 26, 34, 39, 47]); // starts + stars
const FINISH = 56;

function globalCell(color, progress) {
  if (progress < 0 || progress > 50) return -1;
  return (START_OFFSET[color] + progress) % 52;
}

function createGame(playerColors) {
  return {
    players: playerColors.map((color) => ({
      color,
      pawns: [-1, -1, -1, -1],
      finished: false,
      rank: 0,
      forfeited: false,
    })),
    turn: 0, // index into players
    dice: 0,
    phase: "roll", // roll -> move -> roll ...
    consecutiveSixes: 0,
    ranksGiven: 0,
    over: false,
    lastEvent: null,
  };
}

function movablePawns(game, playerIdx, dice) {
  const p = game.players[playerIdx];
  const out = [];
  p.pawns.forEach((prog, i) => {
    if (prog === FINISH) return;
    if (prog === -1) { if (dice === 6) out.push(i); return; }
    if (prog + dice <= FINISH) out.push(i);
  });
  return out;
}

function activePlayers(game) {
  return game.players.filter((p) => !p.finished && !p.forfeited);
}

function nextTurn(game) {
  game.dice = 0;
  game.phase = "roll";
  game.consecutiveSixes = 0;
  if (activePlayers(game).length <= 1) { finishGame(game); return; }
  let n = game.turn;
  do { n = (n + 1) % game.players.length; }
  while (game.players[n].finished || game.players[n].forfeited);
  game.turn = n;
}

function finishGame(game) {
  game.over = true;
  game.phase = "over";
  const left = activePlayers(game);
  if (left.length === 1 && !left[0].rank) left[0].rank = ++game.ranksGiven;
}

// Roll dice for current player. rng: () => 1..6 (injectable for tests).
// Returns event object describing what happened.
function rollDice(game, rng) {
  if (game.over || game.phase !== "roll") return { error: "not_roll_phase" };
  const dice = rng();
  game.dice = dice;
  const player = game.players[game.turn];
  if (dice === 6) game.consecutiveSixes++; else game.consecutiveSixes = 0;

  if (game.consecutiveSixes >= 3) {
    const ev = { type: "three_sixes", color: player.color, dice };
    game.lastEvent = ev;
    nextTurn(game);
    return ev;
  }
  const moves = movablePawns(game, game.turn, dice);
  if (moves.length === 0) {
    const ev = { type: "no_move", color: player.color, dice };
    game.lastEvent = ev;
    // No extra turn even on six if nothing can move? Standard: six still
    // grants another roll only when a pawn moved; keep simple: pass turn
    // unless dice==6 and some pawn is out but blocked by exact-finish rule.
    if (dice === 6) { game.phase = "roll"; game.dice = 0; }
    else nextTurn(game);
    return ev;
  }
  game.phase = "move";
  const ev = { type: "rolled", color: player.color, dice, moves };
  game.lastEvent = ev;
  return ev;
}

// Move pawn pawnIdx for current player using game.dice.
function movePawn(game, pawnIdx) {
  if (game.over || game.phase !== "move") return { error: "not_move_phase" };
  const player = game.players[game.turn];
  const dice = game.dice;
  const moves = movablePawns(game, game.turn, dice);
  if (!moves.includes(pawnIdx)) return { error: "illegal_move" };

  const from = player.pawns[pawnIdx];
  const to = from === -1 ? 0 : from + dice;
  player.pawns[pawnIdx] = to;

  const captured = [];
  const cell = globalCell(player.color, to);
  if (cell >= 0 && !SAFE_CELLS.has(cell)) {
    game.players.forEach((opp, oi) => {
      if (oi === game.turn || opp.finished || opp.forfeited) return;
      opp.pawns.forEach((prog, pi) => {
        if (globalCell(opp.color, prog) === cell) {
          opp.pawns[pi] = -1;
          captured.push({ color: opp.color, pawn: pi });
        }
      });
    });
  }

  const pawnFinished = to === FINISH;
  let playerFinished = false;
  if (player.pawns.every((p) => p === FINISH)) {
    player.finished = true;
    player.rank = ++game.ranksGiven;
    playerFinished = true;
  }

  const ev = {
    type: "moved", color: player.color, pawn: pawnIdx, from, to, dice,
    captured, pawnFinished, playerFinished,
    rank: player.rank || 0,
  };
  game.lastEvent = ev;

  if (activePlayers(game).length <= 1) { finishGame(game); return ev; }

  const extraTurn = dice === 6 || captured.length > 0 || pawnFinished;
  if (extraTurn && !playerFinished) {
    game.dice = 0;
    game.phase = "roll";
    // consecutiveSixes only counts sixes; capture/finish extra roll keeps count
    if (dice !== 6) game.consecutiveSixes = 0;
  } else {
    nextTurn(game);
  }
  return ev;
}

function forfeit(game, playerIdx) {
  const p = game.players[playerIdx];
  if (!p || p.finished || p.forfeited) return;
  p.forfeited = true;
  p.pawns = [-1, -1, -1, -1];
  if (activePlayers(game).length <= 1) { finishGame(game); return; }
  if (game.turn === playerIdx) nextTurn(game);
}

// Simple bot: prefer capture > finish > leave base > move furthest > safe landing
function botChoose(game, playerIdx, dice) {
  const moves = movablePawns(game, playerIdx, dice);
  if (!moves.length) return -1;
  const player = game.players[playerIdx];
  let best = moves[0], bestScore = -1e9;
  for (const i of moves) {
    const from = player.pawns[i];
    const to = from === -1 ? 0 : from + dice;
    let score = to;
    if (from === -1) score += 30;
    if (to === FINISH) score += 60;
    const cell = globalCell(player.color, to);
    if (cell >= 0 && SAFE_CELLS.has(cell)) score += 15;
    if (cell >= 0 && !SAFE_CELLS.has(cell)) {
      game.players.forEach((opp, oi) => {
        if (oi === playerIdx) return;
        opp.pawns.forEach((prog) => {
          if (globalCell(opp.color, prog) === cell) score += 80;
        });
      });
      // danger: opponent within 6 behind
      for (let d = 1; d <= 6; d++) {
        const behind = (cell - d + 52) % 52;
        game.players.forEach((opp, oi) => {
          if (oi === playerIdx) return;
          opp.pawns.forEach((prog) => {
            if (globalCell(opp.color, prog) === behind) score -= 10;
          });
        });
      }
    }
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best;
}

module.exports = {
  COLORS, START_OFFSET, SAFE_CELLS, FINISH,
  globalCell, createGame, movablePawns, rollDice, movePawn, forfeit, botChoose,
};
