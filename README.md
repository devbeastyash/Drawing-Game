# Sketch & Guess

Real-time multiplayer drawing-and-guessing game inspired by party classics. Players gather in rooms, take turns drawing a random word, and guess in the shared chat for points.

## Features
- Create/join rooms via 5-character code with custom round count, timer, and player cap
- Lobby view with host controls and live player list
- Real-time collaborative canvas with color palette, brush sizing, undo, and clear
- Word choice modal for the current drawer and automatic hint reveals
- Chat-driven guessing system with scoring for speed and drawer participation
- Round rotation, automatic timers, scoreboards, and final leaderboard with play-again support

## Getting Started
### Requirements
- [Node.js](https://nodejs.org/) 18+ (includes npm)

### Installation
```bash
npm install
```

### Run the server
```bash
npm start
```
Then open `http://localhost:3000` in your browser. Share the same URL with friends on the same network so they can join using the generated room code.

## Project Structure
```
.
├── public/
│   ├── index.html      # Single-page UI
│   ├── style.css       # Responsive layout/design
│   └── client.js       # Front-end game logic + sockets
├── server.js           # Express + Socket.IO backend
└── package.json        # Dependencies and scripts
```

## Game Loop & Socket Events
1. **Room lifecycle**
   - `createRoom` / `joinRoom`: clients send nickname (and room code) to enter a lobby. The server tracks players, assigns a host, and emits `roomJoined` followed by `roomUpdate` messages describing the lobby.
   - Host presses “Start Game” → `startGame` triggers the backend to reset scores and kick off `startNextRound`.
2. **Choosing a word**
   - For each round the server selects 3 candidate words and emits `drawerWordOptions` only to the drawer. The drawer responds via `selectWord`. Until a word is chosen the room status is `choosing` and other players see a waiting message.
3. **Drawing phase**
   - Once a word is chosen, the server starts the timer and sends periodic `roomUpdate` messages containing drawer info, masked word, and remaining time.
   - The drawer’s browser streams pointer activity through `drawAction` events using `strokePreview` (real-time segments) and `strokeCommit` (final stroke). The server relays previews immediately to other players and stores committed strokes to sync late joiners via `canvasSync`. Drawers can send `clearCanvas` and `undoStroke` commands for extra control.
4. **Guessing & scoring**
   - Guessers submit chat messages via `sendGuess`. The server compares normalized guesses to the secret word. Correct guesses trigger `playerGuessed` notifications, award points based on remaining time, and mark the drawer’s bonus. Wrong guesses are broadcast as chat messages.
   - If everyone guesses correctly or the timer expires, the backend emits `roundEnded`, reveals the word, and either queues the next round or `gameEnded` when all rounds finish.
5. **Endgame / replay**
   - After the final round the leaderboard is sent via `gameEnded`. Hosts can emit `playAgain` to reset scores/settings for another session without leaving the room.

The server keeps authoritative state for rooms, players, timers, and scoring, ensuring consistency even if clients refresh or reconnect.
