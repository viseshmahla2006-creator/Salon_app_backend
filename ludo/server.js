// Ludo Humans — realtime rooms over WebSocket (ws). Server-authoritative.
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const L = require("./logic");

const rooms = new Map(); // code -> room
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const TURN_MS = 30000;
const MOVE_MS = 20000;

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () =>
      CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
}
const token = () => crypto.randomBytes(12).toString("hex");
const rng = () => crypto.randomInt(1, 7);

const BOT_NAMES = ["Robo Buddy", "Computer Friend", "Machine King"];
const BOT_PACE = { // [roll delay, move delay] — visible pace, never sluggish
  easy: [1150, 1000], normal: [850, 760], hard: [580, 540],
};
const BOT_TEASE = {
  capture: [
    { type: "chat", text: "Go home! 💥" }, { type: "emote", emote: "😂" },
    { type: "chat", text: "Bomb blast! 💣" }, { type: "emote", emote: "🔥" },
  ],
  captured: [
    { type: "emote", emote: "😭" }, { type: "chat", text: "Oh no! 😡" },
    { type: "chat", text: "I will take revenge! 👀" },
  ],
  six: [{ type: "emote", emote: "😎" }, { type: "chat", text: "I rolled a six! 🎲" }],
  finish: [{ type: "emote", emote: "🕺" }, { type: "chat", text: "One human reached home! 🏠" }],
};

function publicRoom(room) {
  return {
    code: room.code,
    started: room.started,
    hostId: room.hostId,
    mode: room.mode || "multi",
    solo: room.mode === "solo",
    difficulty: room.difficulty || "normal",
    players: room.players.map((p) => ({
      id: p.id, name: p.name, color: p.color, isBot: !!p.isBot,
      difficulty: p.isBot ? (p.difficulty || room.difficulty || "normal") : undefined,
      connected: !!p.ws, forfeited: !!p.forfeited,
    })),
    game: room.game ? {
      players: room.game.players,
      turn: room.game.turn,
      dice: room.game.dice,
      phase: room.game.phase,
      over: room.game.over,
      lastEvent: room.game.lastEvent,
      turnColor: room.game.players[room.game.turn]?.color,
      moves: room.game.phase === "move"
        ? L.movablePawns(room.game, room.game.turn, room.game.dice) : [],
    } : null,
  };
}

function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  room.players.forEach((p) => {
    if (p.ws && p.ws.readyState === 1) p.ws.send(data);
  });
}
function sendState(room, event) {
  broadcast(room, { type: "state", room: publicRoom(room), event: event || null });
}

function clearTimer(room) {
  if (room.timer) { clearTimeout(room.timer); room.timer = null; }
}

function botTease(room, bot, kind, probability) {
  if (!bot || !bot.isBot) return;
  const now = Date.now();
  if (bot.lastTease && now - bot.lastTease < 8000) return;
  if (Math.random() > (probability == null ? 0.55 : probability)) return;
  bot.lastTease = now;
  const options = BOT_TEASE[kind] || [];
  if (!options.length) return;
  const pick = options[crypto.randomInt(options.length)];
  setTimeout(() => {
    if (!rooms.has(room.code)) return;
    broadcast(room, {
      type: pick.type, from: bot.name, color: bot.color,
      emote: pick.emote || "", text: pick.text || "", target: "",
    });
  }, 650);
}

function scheduleTurn(room) {
  clearTimer(room);
  if (!room.game || room.game.over) return;
  const cur = room.players[room.game.turn];
  if (!cur) return;
  // In solo mode, pause if the human disconnects; bots must not play alone.
  if (room.mode === "solo" && !room.players.some((p) => !p.isBot && p.ws)) return;
  if (cur.isBot) {
    const pace = BOT_PACE[cur.difficulty || room.difficulty || "normal"] || BOT_PACE.normal;
    room.timer = setTimeout(() => botAct(room), pace[0]);
    return;
  }
  const ms = room.game.phase === "move" ? MOVE_MS : TURN_MS;
  room.timer = setTimeout(() => {
    if (!room.game || room.game.over) return;
    if (room.game.phase === "roll") {
      const ev = L.rollDice(room.game, rng);
      sendState(room, { ...ev, auto: true });
      scheduleTurn(room);
    } else {
      const moves = L.movablePawns(room.game, room.game.turn, room.game.dice);
      if (moves.length) {
        const ev = L.movePawn(room.game, moves[0]);
        sendState(room, { ...ev, auto: true });
      }
      scheduleTurn(room);
    }
  }, ms);
}

function botAct(room) {
  if (!room.game || room.game.over) return;
  if (room.mode === "solo" && !room.players.some((p) => !p.isBot && p.ws)) return;
  const idx = room.game.turn;
  const bot = room.players[idx];
  if (!bot || !bot.isBot) return;
  if (room.game.phase === "roll") {
    const ev = L.rollDice(room.game, rng);
    sendState(room, ev);
    if (ev.dice === 6) botTease(room, bot, "six", 0.3);
    if (room.game.phase === "move" && room.game.turn === idx) {
      const pace = BOT_PACE[bot.difficulty || room.difficulty || "normal"] || BOT_PACE.normal;
      room.timer = setTimeout(() => {
        if (!room.game || room.game.over || room.game.phase !== "move" || room.game.turn !== idx) return;
        const pick = L.botChoose(room.game, idx, room.game.dice, bot.difficulty || room.difficulty);
        const ev2 = L.movePawn(room.game, pick);
        sendState(room, ev2);
        if (ev2.captured && ev2.captured.length) botTease(room, bot, "capture", 0.75);
        else if (ev2.pawnFinished) botTease(room, bot, "finish", 0.6);
        scheduleTurn(room);
      }, pace[1]);
      return;
    }
    scheduleTurn(room);
  }
}

function addBot(room, difficulty) {
  const taken = new Set(room.players.map((p) => p.color));
  const color = L.COLORS.find((c) => !taken.has(c));
  if (!color) return null;
  const botNo = room.players.filter((p) => p.isBot).length;
  const bot = {
    id: "bot" + token().slice(0, 6), token: token(),
    name: "🤖 " + (BOT_NAMES[botNo] || "Computer " + (botNo + 1)),
    color, ws: null, isBot: true, forfeited: false,
    difficulty: L.normalizeDifficulty(difficulty || room.difficulty),
    lastTease: 0,
  };
  room.players.push(bot);
  return bot;
}

function startGame(room) {
  room.started = true;
  room.game = L.createGame(room.players.map((p) => p.color));
  sendState(room, { type: "started" });
  scheduleTurn(room);
}

function attachLudo(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: "/ludo-ws" });

  wss.on("connection", (ws) => {
    let me = null; // {room, player}
    const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
    const fail = (message) => send({ type: "error", message });

    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      try { handle(msg); } catch (e) { fail("Something went wrong, please try again"); }
    });

    function joinRoom(room, name, colorWanted, existing) {
      let player = existing;
      if (!player) {
        const taken = new Set(room.players.map((p) => p.color));
        let color = L.COLORS.includes(colorWanted) && !taken.has(colorWanted)
          ? colorWanted : L.COLORS.find((c) => !taken.has(c));
        if (!color) return fail("Room is full (4 players)");
        player = {
          id: token().slice(0, 8), token: token(),
          name: String(name || "Player").slice(0, 16),
          color, ws: null, isBot: false, forfeited: false,
        };
        room.players.push(player);
      }
      if (player.ws && player.ws !== ws) { try { player.ws.close(); } catch {} }
      player.ws = ws;
      me = { room, player };
      send({
        type: "joined", code: room.code, playerId: player.id,
        token: player.token, color: player.color,
      });
      sendState(room, { type: "player_joined", name: player.name, color: player.color });
      if (room.started && room.game && !room.game.over) scheduleTurn(room);
    }

    function handle(msg) {
      if (msg.type === "create") {
        const room = {
          code: makeCode(), players: [], hostId: null, mode: "multi",
          difficulty: "normal",
          started: false, game: null, timer: null, createdAt: Date.now(),
        };
        rooms.set(room.code, room);
        joinRoom(room, msg.name, msg.color);
        if (me) { room.hostId = me.player.id; sendState(room); }
        return;
      }
      if (msg.type === "create_solo") {
        const bots = Math.max(1, Math.min(3, Number(msg.bots) || 1));
        const room = {
          code: makeCode(), players: [], hostId: null, mode: "solo",
          difficulty: L.normalizeDifficulty(msg.difficulty),
          started: false, game: null, timer: null, createdAt: Date.now(),
        };
        rooms.set(room.code, room);
        joinRoom(room, msg.name, msg.color);
        if (!me) { rooms.delete(room.code); return; }
        room.hostId = me.player.id;
        for (let i = 0; i < bots; i++) addBot(room, room.difficulty);
        startGame(room); // no code/lobby — instant battle
        return;
      }
      if (msg.type === "join") {
        const room = rooms.get(String(msg.code || "").toUpperCase().trim());
        if (!room) return fail("Room not found — check the code");
        if (msg.token) {
          const existing = room.players.find((p) => p.token === msg.token);
          if (existing) return joinRoom(room, existing.name, existing.color, existing);
        }
        if (room.started) return fail("The game has already started");
        if (room.players.length >= 4) return fail("Room is full (4 players)");
        return joinRoom(room, msg.name, msg.color);
      }
      if (!me) return fail("Join a room first");
      const { room, player } = me;
      const myIdx = room.players.indexOf(player);

      if (msg.type === "add_bot") {
        if (room.hostId !== player.id) return fail("Only the host can add a bot");
        if (room.started) return fail("The game has already started");
        if (room.players.length >= 4) return fail("Room is full");
        if (msg.difficulty) room.difficulty = L.normalizeDifficulty(msg.difficulty);
        const bot = addBot(room, room.difficulty);
        if (!bot) return fail("Room is full");
        return sendState(room, { type: "bot_added", color: bot.color });
      }
      if (msg.type === "start") {
        if (room.hostId !== player.id) return fail("Only the host can start the game");
        if (room.players.length < 2) return fail("At least 2 players are needed (you can add a bot)");
        if (room.started) return;
        return startGame(room);
      }
      if (msg.type === "roll") {
        if (!room.game || room.game.turn !== myIdx) return fail("It is not your turn");
        const ev = L.rollDice(room.game, rng);
        if (ev.error) return fail("You cannot roll the dice right now");
        sendState(room, ev);
        return scheduleTurn(room);
      }
      if (msg.type === "move") {
        if (!room.game || room.game.turn !== myIdx) return fail("It is not your turn");
        const ev = L.movePawn(room.game, Number(msg.pawn));
        if (ev.error) return fail("That move is not allowed");
        sendState(room, ev);
        if (ev.captured) {
          ev.captured.forEach((c) => {
            const bot = room.players.find((p) => p.isBot && p.color === c.color);
            if (bot) botTease(room, bot, "captured", 0.8);
          });
        }
        return scheduleTurn(room);
      }
      if (msg.type === "emote" || msg.type === "chat" || msg.type === "bomb") {
        const now = Date.now();
        if (player.lastEmote && now - player.lastEmote < 800) return;
        player.lastEmote = now;
        return broadcast(room, {
          type: msg.type,
          from: player.name, color: player.color,
          emote: String(msg.emote || "").slice(0, 8),
          text: String(msg.text || "").slice(0, 60),
          target: String(msg.target || "").slice(0, 10),
        });
      }
      if (msg.type === "leave") {
        player.forfeited = true;
        if (room.game && !room.game.over) {
          L.forfeit(room.game, myIdx);
          sendState(room, { type: "forfeit", name: player.name, color: player.color });
          scheduleTurn(room);
        } else if (!room.started) {
          room.players.splice(myIdx, 1);
          if (room.hostId === player.id && room.players.length) {
            const human = room.players.find((p) => !p.isBot);
            room.hostId = human ? human.id : room.players[0].id;
          }
          sendState(room, { type: "player_left", name: player.name });
        }
        me = null;
        return;
      }
      if (msg.type === "rematch") {
        if (room.hostId !== player.id) return fail("Only the host can start a rematch");
        if (!room.game || !room.game.over) return;
        room.players.forEach((p) => { p.forfeited = false; });
        return startGame(room);
      }
    }

    ws.on("close", () => {
      if (!me) return;
      const { room, player } = me;
      if (player.ws === ws) player.ws = null;
      sendState(room, { type: "player_disconnected", name: player.name, color: player.color });
      // Empty room cleanup after 10 min
      setTimeout(() => {
        if (rooms.get(room.code) === room &&
            !room.players.some((p) => !p.isBot && p.ws)) {
          clearTimer(room);
          rooms.delete(room.code);
        }
      }, 10 * 60 * 1000);
    });
  });

  return wss;
}

module.exports = { attachLudo };
