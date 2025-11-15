const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');

const PORT = process.env.PORT || 3000;
const ROUND_PADDING_MS = 4000;
const app = express();
app.use(express.static('public'));

const server = http.createServer(app);
const io = new Server(server);

const WORDS = [
  'apple','house','tree','car','dog','cat','river','mountain','phone','guitar','pizza','bottle','chair',
  'camera','balloon','cloud','flower','sun','moon','computer','book','banana','robot','airplane','bicycle',
  'lamp','watch','door','cupcake','truck','train','hat','umbrella','pencil','cake','spoon','fork','television'
];

const rooms = new Map();
const socketToRoom = new Map();
const socketToPlayer = new Map();

function initializeCycle(room) {
  const eligible = room.players.filter(p => p.connected);
  room.cycleParticipants = new Set(eligible.map(p => p.id));
  room.drawnThisCycle = new Set();
}

function cycleComplete(room) {
  if (!room.cycleParticipants || !room.drawnThisCycle) {
    return false;
  }
  return room.cycleParticipants.size > 0 && room.drawnThisCycle.size >= room.cycleParticipants.size;
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function sanitizeRoom(room, forPlayerId = null) {
  const drawerId = room?.currentRound?.drawerId || null;
  const secretWord = room?.currentRound?.secretWord || null;
  const revealedPattern = room?.currentRound?.pattern
    ? room.currentRound.pattern.join(' ')
    : null;
  const roundEnd = room?.currentRound?.endsAt || null;
  const now = Date.now();
  const remaining = roundEnd ? Math.max(0, Math.ceil((roundEnd - now) / 1000)) : 0;
  return {
    code: room.code,
    hostId: room.hostId,
    status: room.status,
    settings: room.settings,
    players: room.players.map(p => ({
      id: p.id,
      nickname: p.nickname,
      score: p.score,
      connected: p.connected,
      hasGuessed: !!p.hasGuessed
    })),
    round: room.currentRound
      ? {
          number: room.currentRound.number,
          totalRounds: room.settings.rounds,
          drawerId,
          pattern: (forPlayerId === drawerId && secretWord) ? secretWord.toUpperCase() : revealedPattern,
          maskedWord: revealedPattern,
          guessedCount: room.currentRound.guessedPlayers
            ? room.currentRound.guessedPlayers.size
            : 0,
          totalGuessers: room.players.filter(pl => pl.id !== drawerId).length,
          timeRemaining: remaining,
          wordChosen: !!room.currentRound.wordChosen
        }
      : null,
    youAreDrawer: forPlayerId ? forPlayerId === drawerId : false
  };
}

function broadcastRoom(room) {
  room.players.forEach(player => {
    if (player.connected) {
      io.to(player.socketId).emit('roomUpdate', sanitizeRoom(room, player.id));
    }
  });
}

function resetPlayerState(room) {
  room.players.forEach(p => {
    p.hasGuessed = false;
  });
}

function chooseWordOptions() {
  const selection = new Set();
  while (selection.size < 3) {
    selection.add(WORDS[Math.floor(Math.random() * WORDS.length)]);
  }
  return Array.from(selection);
}

function revealRandomLetter(room) {
  const word = room.currentRound.secretWord;
  if (!word || !room.currentRound.pattern) return;
  const indices = [];
  for (let i = 0; i < word.length; i += 1) {
    if (room.currentRound.pattern[i] === '_') {
      indices.push(i);
    }
  }
  if (!indices.length) return;
  const idx = indices[Math.floor(Math.random() * indices.length)];
  room.currentRound.pattern[idx] = word[idx].toUpperCase();
  broadcastRoom(room);
}

function scheduleHint(room) {
  const duration = room.settings.roundTime;
  const firstHint = Math.floor(duration * 0.5);
  const secondHint = Math.floor(duration * 0.75);
  room.currentRound.hintTimeouts = [firstHint, secondHint].map(seconds => {
    return setTimeout(() => revealRandomLetter(room), seconds * 1000);
  });
}

function clearHintTimers(room) {
  if (!room.currentRound || !room.currentRound.hintTimeouts) {
    return;
  }
  room.currentRound.hintTimeouts.forEach(t => clearTimeout(t));
  room.currentRound.hintTimeouts = [];
}

function attemptResume(room) {
  if (
    room.status === 'waiting' &&
    !room.currentRound &&
    room.players.filter(p => p.connected).length >= 2
  ) {
    room.status = 'in-progress';
    startNextRound(room);
  }
}

function stopTimer(room) {
  if (room.currentRound?.timerInterval) {
    clearInterval(room.currentRound.timerInterval);
    room.currentRound.timerInterval = null;
  }
  clearHintTimers(room);
}

function updateHost(room) {
  if (room.players.some(p => p.id === room.hostId && p.connected)) {
    return;
  }
  const nextHost = room.players.find(p => p.connected);
  if (nextHost) {
    room.hostId = nextHost.id;
  }
}

function cleanupRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  stopTimer(room);
  rooms.delete(code);
}

function endRound(room, reason = 'time') {
  if (!room.currentRound) return;
  stopTimer(room);
  const secretWord = room.currentRound.secretWord;
  room.canvasHistory = [];
  io.to(room.code).emit('drawAction', { type: 'clear' });
  room.status = 'between-rounds';
  room.players.forEach(p => (p.hasGuessed = p.hasGuessed || false));
  broadcastRoom(room);
  io.to(room.code).emit('roundEnded', {
    reason,
    word: secretWord,
    roundNumber: room.currentRound.number
  });
  room.currentRound = null;
  const cycleFinished = cycleComplete(room);
  let shouldEndGame = false;
  if (cycleFinished) {
    if (room.roundNumber >= room.settings.rounds) {
      shouldEndGame = true;
    } else {
      room.roundNumber += 1;
      initializeCycle(room);
    }
  }
  if (shouldEndGame) {
    room.status = 'ended';
    const leaderboard = [...room.players]
      .sort((a, b) => b.score - a.score)
      .map(p => ({ id: p.id, nickname: p.nickname, score: p.score }));
    io.to(room.code).emit('gameEnded', { leaderboard });
    broadcastRoom(room);
    return;
  }
  setTimeout(() => startNextRound(room), ROUND_PADDING_MS);
}

function startTimer(room) {
  const duration = room.settings.roundTime;
  room.currentRound.startTime = Date.now();
  room.currentRound.endsAt = room.currentRound.startTime + duration * 1000;
  room.currentRound.timerInterval = setInterval(() => {
    const remaining = room.currentRound.endsAt - Date.now();
    if (remaining <= 0) {
      clearInterval(room.currentRound.timerInterval);
      room.currentRound.timerInterval = null;
      endRound(room, 'time');
    } else {
      broadcastRoom(room);
    }
  }, 1000);
  scheduleHint(room);
}

function startNextRound(room) {
  resetPlayerState(room);
  room.status = 'choosing';
  const totalPlayers = room.players.length;
  const connectedPlayers = room.players.filter(p => p.connected);
  if (connectedPlayers.length < 2) {
    room.status = 'waiting';
    io.to(room.code).emit('systemMessage', 'Waiting for more players to continue the game.');
    broadcastRoom(room);
    return;
  }
  if (!totalPlayers) return;
  if (!room.cycleParticipants || !room.drawnThisCycle) {
    initializeCycle(room);
  }
  let drawerData = null;
  for (let step = 1; step <= totalPlayers; step += 1) {
    const idx = (room.roundIndex + step) % totalPlayers;
    const candidate = room.players[idx];
    if (!candidate.connected) {
      continue;
    }
    if (!room.cycleParticipants.has(candidate.id)) {
      continue;
    }
    if (room.drawnThisCycle.has(candidate.id)) {
      continue;
    }
    drawerData = { idx, player: candidate };
    break;
  }
  if (!drawerData) {
    room.status = 'waiting';
    io.to(room.code).emit('systemMessage', 'Need more available players to continue the round.');
    broadcastRoom(room);
    return;
  }
  room.roundIndex = drawerData.idx;
  const drawer = drawerData.player;
  room.drawnThisCycle.add(drawer.id);
  room.currentRound = {
    number: room.roundNumber || 1,
    drawerId: drawer.id,
    secretWord: null,
    pattern: null,
    guessedPlayers: new Set(),
    canvas: [],
    wordChosen: false,
    hintTimeouts: []
  };
  room.canvasHistory = [];
  broadcastRoom(room);
  io.to(drawer.socketId).emit('drawerWordOptions', {
    options: chooseWordOptions()
  });
  io.to(room.code).emit('systemMessage', `${drawer.nickname} is choosing a word...`);
}

function startGame(room) {
  if (room.status !== 'lobby') return;
  room.status = 'in-progress';
  room.roundIndex = -1;
  room.roundNumber = 1;
  room.currentRound = null;
  initializeCycle(room);
  room.players.forEach(p => {
    p.score = 0;
    p.hasGuessed = false;
  });
  broadcastRoom(room);
  startNextRound(room);
}

function findPlayer(room, playerId) {
  return room.players.find(p => p.id === playerId);
}

function getPlayerBySocket(room, socketId) {
  return room.players.find(p => p.socketId === socketId);
}

function ensureRoomSlot(room, nickname) {
  const existing = room.players.find(p => p.nickname === nickname);
  if (existing) {
    if (existing.connected) {
      return { error: 'Nickname already in use in this room.' };
    }
    return { player: existing, rejoining: true };
  }
  if (room.players.length >= room.settings.maxPlayers) {
    return { error: 'Room is full.' };
  }
  const player = {
    id: uuidv4(),
    nickname,
    score: 0,
    hasGuessed: false,
    socketId: null,
    connected: false
  };
  room.players.push(player);
  return { player, rejoining: false };
}

function ensureDrawerActive(room) {
  if (!room.currentRound) return;
  const drawer = findPlayer(room, room.currentRound.drawerId);
  if (drawer && drawer.connected) return;
  io.to(room.code).emit('systemMessage', 'Drawer disconnected. Moving to next round.');
  endRound(room, 'drawer-disconnected');
}

io.on('connection', socket => {
  socket.on('createRoom', payload => {
    const nickname = (payload?.nickname || '').trim();
    const rounds = Number(payload?.rounds) || 3;
    const roundTime = Number(payload?.roundTime) || 80;
    const maxPlayers = Math.min(8, Math.max(2, Number(payload?.maxPlayers) || 8));
    if (!nickname) {
      socket.emit('roomError', 'Nickname is required.');
      return;
    }
    const code = generateRoomCode();
    const room = {
      code,
      hostId: null,
      settings: { rounds: Math.max(1, rounds), roundTime: Math.max(30, roundTime), maxPlayers },
      status: 'lobby',
      players: [],
      roundIndex: -1,
      roundNumber: 0,
      currentRound: null,
      canvasHistory: [],
      drawnThisCycle: null,
      cycleParticipants: null
    };
    rooms.set(code, room);
    const player = {
      id: uuidv4(),
      nickname,
      score: 0,
      hasGuessed: false,
      socketId: socket.id,
      connected: true
    };
    room.players.push(player);
    room.hostId = player.id;
    socket.join(code);
    socketToRoom.set(socket.id, code);
    socketToPlayer.set(socket.id, player.id);
    socket.emit('roomJoined', { room: sanitizeRoom(room, player.id), playerId: player.id });
    broadcastRoom(room);
    io.to(room.code).emit('systemMessage', `${nickname} created the room.`);
  });

  socket.on('joinRoom', payload => {
    const nickname = (payload?.nickname || '').trim();
    const code = (payload?.code || '').toUpperCase();
    if (!nickname || !code) {
      socket.emit('roomError', 'Nickname and room code are required.');
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      socket.emit('roomError', 'Room not found.');
      return;
    }
    if (room.status === 'ended') {
      socket.emit('roomError', 'Game already ended.');
      return;
    }
    const { player, error, rejoining } = ensureRoomSlot(room, nickname);
    if (error) {
      socket.emit('roomError', error);
      return;
    }
    player.socketId = socket.id;
    player.connected = true;
    if (rejoining && room.cycleParticipants && room.status !== 'lobby') {
      room.cycleParticipants.add(player.id);
    }
    socket.join(code);
    socketToRoom.set(socket.id, code);
    socketToPlayer.set(socket.id, player.id);
    socket.emit('roomJoined', { room: sanitizeRoom(room, player.id), playerId: player.id });
    broadcastRoom(room);
    io.to(room.code).emit('systemMessage', `${nickname} joined the room.`);
    attemptResume(room);
    if (room.currentRound && room.canvasHistory.length) {
      io.to(socket.id).emit('canvasSync', room.canvasHistory);
    }
  });

  socket.on('startGame', () => {
    const code = socketToRoom.get(socket.id);
    const playerId = socketToPlayer.get(socket.id);
    const room = rooms.get(code);
    if (!room || room.hostId !== playerId) {
      return;
    }
    if (room.players.length < 2) {
      socket.emit('roomError', 'Need at least 2 players to start.');
      return;
    }
    startGame(room);
  });

  socket.on('selectWord', word => {
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room || !room.currentRound) return;
    const playerId = socketToPlayer.get(socket.id);
    if (room.currentRound.drawerId !== playerId) return;
    if (room.currentRound.wordChosen) return;
    if (!word || typeof word !== 'string') return;
    const normalized = word.trim().toLowerCase();
    if (!WORDS.includes(normalized)) return;
    room.currentRound.secretWord = normalized;
    room.currentRound.pattern = Array.from({ length: normalized.length }, () => '_');
    room.currentRound.wordChosen = true;
    room.status = 'in-progress';
    io.to(room.code).emit('systemMessage', `Round ${room.currentRound.number} begins!`);
    startTimer(room);
    broadcastRoom(room);
  });

  socket.on('sendGuess', message => {
    const text = (message || '').trim();
    if (!text) return;
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return;
    const playerId = socketToPlayer.get(socket.id);
    const player = findPlayer(room, playerId);
    if (!player || !room.currentRound || !room.currentRound.wordChosen) return;
    if (player.id === room.currentRound.drawerId) {
      socket.emit('roomError', 'Drawer cannot guess.');
      return;
    }
    if (player.hasGuessed) {
      return;
    }
    const guess = text.toLowerCase();
    if (guess === room.currentRound.secretWord) {
      player.hasGuessed = true;
      room.currentRound.guessedPlayers.add(player.id);
      const remaining = Math.max(0, room.currentRound.endsAt - Date.now());
      const bonus = Math.ceil(remaining / 1000) * 2;
      const drawer = findPlayer(room, room.currentRound.drawerId);
      const guessScore = 100 + bonus;
      player.score += guessScore;
      if (drawer) {
        drawer.score += 50;
      }
      io.to(room.code).emit('playerGuessed', {
        playerId: player.id,
        nickname: player.nickname
      });
      broadcastRoom(room);
      const activeGuessers = room.players.filter(p => p.id !== room.currentRound.drawerId);
      const allGuessed = activeGuessers.every(p => p.hasGuessed);
      if (allGuessed) {
        endRound(room, 'all-guessed');
      }
      return;
    }
    io.to(room.code).emit('chatMessage', {
      nickname: player.nickname,
      text
    });
  });

  socket.on('sendMessage', text => {
    const message = (text || '').trim();
    if (!message) return;
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return;
    const playerId = socketToPlayer.get(socket.id);
    const player = findPlayer(room, playerId);
    if (!player) return;
    io.to(room.code).emit('chatMessage', {
      nickname: player.nickname,
      text: message
    });
  });

  socket.on('drawAction', payload => {
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room || !room.currentRound || !room.currentRound.wordChosen) return;
    const playerId = socketToPlayer.get(socket.id);
    if (playerId !== room.currentRound.drawerId) return;
    if (!payload) return;
    if (payload.type === 'strokeCommit' && payload.stroke) {
      room.canvasHistory.push(payload.stroke);
    }
    socket.to(code).emit('drawAction', payload);
  });

  socket.on('clearCanvas', () => {
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return;
    const playerId = socketToPlayer.get(socket.id);
    if (!room.currentRound || playerId !== room.currentRound.drawerId) return;
    const action = { type: 'clear' };
    room.canvasHistory = [];
    io.to(code).emit('drawAction', action);
  });

  socket.on('undoStroke', () => {
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room || !room.currentRound) return;
    const playerId = socketToPlayer.get(socket.id);
    if (playerId !== room.currentRound.drawerId) return;
    if (!room.canvasHistory.length) return;
    room.canvasHistory.pop();
    io.to(code).emit('drawAction', { type: 'undo' });
  });

  socket.on('playAgain', () => {
    const code = socketToRoom.get(socket.id);
    const playerId = socketToPlayer.get(socket.id);
    const room = rooms.get(code);
    if (!room || room.hostId !== playerId) return;
    stopTimer(room);
    room.status = 'lobby';
    room.currentRound = null;
    room.roundIndex = -1;
    room.roundNumber = 0;
    room.drawnThisCycle = null;
    room.cycleParticipants = null;
    room.players.forEach(p => {
      p.score = 0;
      p.hasGuessed = false;
    });
    broadcastRoom(room);
  });

  socket.on('disconnect', () => {
    const code = socketToRoom.get(socket.id);
    const playerId = socketToPlayer.get(socket.id);
    socketToRoom.delete(socket.id);
    socketToPlayer.delete(socket.id);
    if (!code || !playerId) {
      return;
    }
    const room = rooms.get(code);
    if (!room) return;
    const player = findPlayer(room, playerId);
    if (!player) return;
    player.connected = false;
    player.socketId = null;
    if (room.drawnThisCycle) {
      room.drawnThisCycle.delete(player.id);
    }
    if (room.cycleParticipants) {
      room.cycleParticipants.delete(player.id);
    }
    io.to(room.code).emit('systemMessage', `${player.nickname} disconnected.`);
    updateHost(room);
    const stillConnected = room.players.some(p => p.connected);
    if (!stillConnected) {
      cleanupRoom(code);
      return;
    }
    if (room.currentRound && room.currentRound.drawerId === player.id) {
      ensureDrawerActive(room);
    }
    broadcastRoom(room);
  });
});

server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
