const socket = io();

let currentScreen = 'home';

const screens = {
  home: document.getElementById('home-screen'),
  lobby: document.getElementById('lobby-screen'),
  game: document.getElementById('game-screen'),
  end: document.getElementById('end-screen')
};

const refs = {
  nickname: document.getElementById('home-nickname'),
  rounds: document.getElementById('rounds'),
  roundTime: document.getElementById('round-time'),
  maxPlayers: document.getElementById('max-players'),
  roomCode: document.getElementById('room-code'),
  createBtn: document.getElementById('create-room-btn'),
  joinBtn: document.getElementById('join-room-btn'),
  startBtn: document.getElementById('start-game-btn'),
  leaveBtn: document.getElementById('back-home-btn'),
  homeBtn: document.getElementById('home-btn'),
  playAgainBtn: document.getElementById('play-again-btn'),
  lobbyCode: document.getElementById('lobby-code'),
  lobbyPlayers: document.getElementById('lobby-players'),
  lobbySettings: document.getElementById('lobby-settings'),
  lobbyStatus: document.getElementById('lobby-status'),
  homeError: document.getElementById('home-error'),
  roundLabel: document.getElementById('round-label'),
  drawerLabel: document.getElementById('drawer-label'),
  wordDisplay: document.getElementById('word-display'),
  timerDisplay: document.getElementById('timer-display'),
  statusMessage: document.getElementById('status-message'),
  scoreList: document.getElementById('score-list'),
  chatLog: document.getElementById('chat-log'),
  chatInput: document.getElementById('chat-input'),
  sendChatBtn: document.getElementById('send-chat-btn'),
  canvas: document.getElementById('drawing-canvas'),
  palette: document.getElementById('color-palette'),
  brushSize: document.getElementById('brush-size'),
  undoBtn: document.getElementById('undo-btn'),
  clearBtn: document.getElementById('clear-btn'),
  finalLeaderboard: document.getElementById('final-leaderboard'),
  wordModal: document.getElementById('word-modal'),
  wordOptions: document.getElementById('word-options')
};

const savedNickname = localStorage.getItem('nickname');
if (savedNickname) {
  refs.nickname.value = savedNickname;
}

const paletteColors = ['#000000', '#f94144', '#f3722c', '#f9c74f', '#90be6d', '#577590', '#1d3557', '#ffffff'];
const brushState = {
  color: paletteColors[0],
  size: parseInt(refs.brushSize.value, 10)
};

let currentRoom = null;
let currentPlayerId = null;
let isDrawer = false;
let drawingEnabled = false;
let localHistory = [];
let remoteStrokeRefs = {};
let currentStroke = null;
const ctx = refs.canvas.getContext('2d');

function showScreen(screenId) {
  Object.values(screens).forEach(section => section.classList.add('hidden'));
  const section = screens[screenId];
  if (section) {
    section.classList.remove('hidden');
    currentScreen = screenId;
    if (screenId === 'game') {
      setTimeout(resizeCanvas, 50);
    }
  }
}

function setStatusMessage(message) {
  refs.statusMessage.textContent = message || '';
}

function resizeCanvas() {
  const container = refs.canvas.parentElement;
  const width = container && container.clientWidth ? container.clientWidth : 900;
  const height = Math.min(600, width * 0.65 + 100);
  refs.canvas.width = width;
  refs.canvas.height = height;
  redrawCanvas();
}

window.addEventListener('resize', resizeCanvas);
resizeCanvas();

function updateLobbyView(room) {
  refs.lobbyCode.textContent = `Room Code: ${room.code}`;
  refs.lobbySettings.textContent = `${room.settings.rounds} rounds • ${room.settings.roundTime}s • up to ${room.settings.maxPlayers} players`;
  refs.lobbyPlayers.innerHTML = '';
  room.players.forEach(player => {
    const li = document.createElement('li');
    li.textContent = `${player.nickname}${player.id === room.hostId ? ' (Host)' : ''}${player.connected ? '' : ' (offline)'}`;
    refs.lobbyPlayers.appendChild(li);
  });
  refs.startBtn.disabled = room.hostId !== currentPlayerId;
  refs.lobbyStatus.textContent = room.players.length < 2 ? 'Need at least 2 players to start.' : '';
}

function updateGameView(room) {
  const round = room.round;
  refs.roundLabel.textContent = round ? `Round ${round.number}/${round.totalRounds}` : 'Waiting for next round...';
  if (round && round.drawerId) {
    const drawer = room.players.find(p => p.id === round.drawerId);
    refs.drawerLabel.textContent = drawer ? `${drawer.nickname} is drawing` : '';
    refs.wordDisplay.textContent = round.pattern || '';
    refs.timerDisplay.textContent =
      typeof round.timeRemaining === 'number' ? `${round.timeRemaining}s` : '';
  } else {
    refs.drawerLabel.textContent = '';
    refs.wordDisplay.textContent = '';
    refs.timerDisplay.textContent = '';
  }
  refs.scoreList.innerHTML = '';
  room.players
    .slice()
    .sort((a, b) => b.score - a.score)
    .forEach(player => {
      const li = document.createElement('li');
      li.innerHTML = `<span>${player.nickname}${player.id === room.round?.drawerId ? ' ✏️' : ''}</span><span>${player.score}</span>`;
      if (player.hasGuessed) {
        li.classList.add('guessed');
      }
      refs.scoreList.appendChild(li);
    });
  isDrawer = room.youAreDrawer;
  drawingEnabled = Boolean(room.round && room.round.wordChosen && isDrawer);
  if (!isDrawer) {
    hideWordModal();
  }
  refs.canvas.classList.toggle('disabled', !drawingEnabled);
  refs.chatInput.disabled = isDrawer;
  refs.chatInput.placeholder = isDrawer ? 'You are drawing this round' : 'Type your guess...';
  refs.undoBtn.disabled = !drawingEnabled;
  refs.clearBtn.disabled = !drawingEnabled;
  let message = '';
  if (room.status === 'choosing') {
    message = isDrawer
      ? 'Pick one of the secret words to begin.'
      : 'Waiting for the drawer to choose a word...';
  } else if (room.status === 'waiting') {
    message = 'Waiting for more players to continue the game.';
  } else if (room.status === 'between-rounds') {
    message = 'Next round starting soon...';
  } else if (!room.round) {
    message = 'Preparing next round...';
  } else {
    message = isDrawer ? 'Draw clues for the secret word!' : 'Type guesses in the chat!';
  }
  setStatusMessage(message);
}

function updateView(room) {
  currentRoom = room;
  if (!room) return;
  if (room.status === 'lobby') {
    showScreen('lobby');
    updateLobbyView(room);
  } else if (room.status === 'ended') {
    showScreen('end');
  } else {
    showScreen('game');
    updateGameView(room);
  }
}

function addChatEntry({ text, nickname, type }) {
  const div = document.createElement('div');
  div.className = 'chat-entry';
  if (type === 'system') {
    div.classList.add('system');
  }
  if (type === 'correct') {
    div.classList.add('correct');
  }
  if (nickname) {
    div.innerHTML = `<strong>${nickname}:</strong> ${text}`;
  } else {
    div.textContent = text;
  }
  refs.chatLog.appendChild(div);
  refs.chatLog.scrollTop = refs.chatLog.scrollHeight;
}

function sendGuess() {
  const value = refs.chatInput.value.trim();
  if (!value) return;
  socket.emit('sendGuess', value);
  refs.chatInput.value = '';
}

refs.sendChatBtn.addEventListener('click', sendGuess);
refs.chatInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    sendGuess();
  }
});

refs.createBtn.addEventListener('click', () => {
  const nickname = refs.nickname.value.trim();
  refs.homeError.textContent = '';
  if (!nickname) {
    refs.homeError.textContent = 'Nickname required';
    return;
  }
  socket.emit('createRoom', {
    nickname,
    rounds: refs.rounds.value,
    roundTime: refs.roundTime.value,
    maxPlayers: refs.maxPlayers.value
  });
  localStorage.setItem('nickname', nickname);
});

refs.joinBtn.addEventListener('click', () => {
  const nickname = refs.nickname.value.trim();
  const code = refs.roomCode.value.trim();
  refs.homeError.textContent = '';
  if (!nickname || !code) {
    refs.homeError.textContent = 'Nickname and code required.';
    return;
  }
  socket.emit('joinRoom', { nickname, code });
  localStorage.setItem('nickname', nickname);
});

refs.startBtn.addEventListener('click', () => socket.emit('startGame'));
refs.playAgainBtn.addEventListener('click', () => socket.emit('playAgain'));

function leaveRoom() {
  window.location.reload();
}
refs.leaveBtn.addEventListener('click', leaveRoom);
refs.homeBtn.addEventListener('click', leaveRoom);

socket.on('roomError', message => {
  if (screens.home.classList.contains('hidden')) {
    addChatEntry({ text: message, type: 'system' });
  } else {
    refs.homeError.textContent = message;
  }
});

socket.on('roomJoined', payload => {
  currentPlayerId = payload.playerId;
  updateView(payload.room);
});

socket.on('roomUpdate', room => {
  updateView(room);
});

socket.on('systemMessage', message => addChatEntry({ text: message, type: 'system' }));
socket.on('chatMessage', payload => addChatEntry({ nickname: payload.nickname, text: payload.text }));
socket.on('playerGuessed', payload => addChatEntry({ text: `${payload.nickname} guessed the word!`, type: 'correct' }));

socket.on('roundEnded', data => {
  addChatEntry({ text: `Round ${data.roundNumber} ended. The word was "${data.word.toUpperCase()}".`, type: 'system' });
});

socket.on('gameEnded', data => {
  refs.finalLeaderboard.innerHTML = '';
  data.leaderboard.forEach(player => {
    const li = document.createElement('li');
    li.textContent = `${player.nickname} - ${player.score}`;
    refs.finalLeaderboard.appendChild(li);
  });
  showScreen('end');
});

socket.on('drawerWordOptions', payload => {
  refs.wordOptions.innerHTML = '';
  payload.options.forEach(option => {
    const btn = document.createElement('button');
    btn.textContent = option.toUpperCase();
    btn.addEventListener('click', () => {
      socket.emit('selectWord', option);
      hideWordModal();
    });
    refs.wordOptions.appendChild(btn);
  });
  showWordModal();
});

function showWordModal() {
  refs.wordModal.classList.remove('hidden');
}

function hideWordModal() {
  refs.wordModal.classList.add('hidden');
}

socket.on('canvasSync', strokes => {
  localHistory = strokes || [];
  remoteStrokeRefs = {};
  redrawCanvas();
});

socket.on('drawAction', payload => {
  if (payload.type === 'strokePreview') {
    handlePreviewStroke(payload);
  } else if (payload.type === 'strokeCommit') {
    if (payload.stroke) {
      localHistory.push(payload.stroke);
      redrawCanvas();
    }
    delete remoteStrokeRefs[payload.strokeId];
  } else if (payload.type === 'clear') {
    localHistory = [];
    remoteStrokeRefs = {};
    ctx.clearRect(0, 0, refs.canvas.width, refs.canvas.height);
  } else if (payload.type === 'undo') {
    localHistory.pop();
    redrawCanvas();
  }
});

function redrawCanvas() {
  ctx.clearRect(0, 0, refs.canvas.width, refs.canvas.height);
  localHistory.forEach(stroke => drawFullStroke(stroke));
}

function drawFullStroke(stroke) {
  const points = stroke.points || [];
  if (!points.length) return;
  ctx.strokeStyle = stroke.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = stroke.size;
  if (points.length === 1) {
    const pt = denormalizePoint(points[0]);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, stroke.size / 2, 0, Math.PI * 2);
    ctx.fillStyle = stroke.color;
    ctx.fill();
    return;
  }
  ctx.beginPath();
  const start = denormalizePoint(points[0]);
  ctx.moveTo(start.x, start.y);
  for (let i = 1; i < points.length; i += 1) {
    const pt = denormalizePoint(points[i]);
    ctx.lineTo(pt.x, pt.y);
  }
  ctx.stroke();
}

function handlePreviewStroke(payload) {
  const { strokeId, color, size, point, mode } = payload;
  if (!strokeId || !point) return;
  const actualPoint = denormalizePoint(point);
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size;
  if (mode === 'start' || !remoteStrokeRefs[strokeId]) {
    remoteStrokeRefs[strokeId] = point;
    ctx.beginPath();
    ctx.arc(actualPoint.x, actualPoint.y, size / 2, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  } else {
    const prev = denormalizePoint(remoteStrokeRefs[strokeId]);
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(actualPoint.x, actualPoint.y);
    ctx.stroke();
    remoteStrokeRefs[strokeId] = point;
  }
}

function normalizePoint(event) {
  const rect = refs.canvas.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  return {
    x: Math.min(Math.max(x, 0), 1),
    y: Math.min(Math.max(y, 0), 1)
  };
}

function denormalizePoint(point) {
  return {
    x: point.x * refs.canvas.width,
    y: point.y * refs.canvas.height
  };
}

function beginStroke(event) {
  if (!drawingEnabled) return;
  event.preventDefault();
  const point = normalizePoint(event);
  currentStroke = {
    strokeId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    color: brushState.color,
    size: brushState.size,
    points: [point]
  };
  drawFullStroke({ color: currentStroke.color, size: currentStroke.size, points: currentStroke.points });
  socket.emit('drawAction', {
    type: 'strokePreview',
    strokeId: currentStroke.strokeId,
    color: currentStroke.color,
    size: currentStroke.size,
    point,
    mode: 'start'
  });
}

function moveStroke(event) {
  if (!currentStroke) return;
  event.preventDefault();
  const point = normalizePoint(event);
  const lastPoint = currentStroke.points[currentStroke.points.length - 1];
  currentStroke.points.push(point);
  ctx.strokeStyle = currentStroke.color;
  ctx.lineWidth = currentStroke.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const from = denormalizePoint(lastPoint);
  const to = denormalizePoint(point);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  socket.emit('drawAction', {
    type: 'strokePreview',
    strokeId: currentStroke.strokeId,
    color: currentStroke.color,
    size: currentStroke.size,
    point,
    mode: 'line'
  });
}

function endStroke() {
  if (!currentStroke) return;
  const strokeCopy = {
    strokeId: currentStroke.strokeId,
    color: currentStroke.color,
    size: currentStroke.size,
    points: currentStroke.points.slice()
  };
  localHistory.push(strokeCopy);
  socket.emit('drawAction', {
    type: 'strokeCommit',
    stroke: strokeCopy,
    strokeId: strokeCopy.strokeId
  });
  currentStroke = null;
}

refs.canvas.addEventListener('pointerdown', beginStroke);
refs.canvas.addEventListener('pointermove', moveStroke);
refs.canvas.addEventListener('pointerleave', endStroke);
window.addEventListener('pointerup', endStroke);

refs.brushSize.addEventListener('input', e => {
  brushState.size = parseInt(e.target.value, 10);
});

function setBrushColor(color) {
  brushState.color = color;
}

paletteColors.forEach(color => {
  const swatch = document.createElement('button');
  swatch.className = 'color-swatch';
  swatch.style.background = color;
  swatch.addEventListener('click', () => setBrushColor(color));
  refs.palette.appendChild(swatch);
});

refs.clearBtn.addEventListener('click', () => socket.emit('clearCanvas'));
refs.undoBtn.addEventListener('click', () => socket.emit('undoStroke'));

hideWordModal();
