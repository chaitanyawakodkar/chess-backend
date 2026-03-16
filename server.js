const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { randomUUID } = require('crypto');
const cors = require('cors');

const db = require('./db');
const authRouter = require('./routes/auth');
const { Game, TIME_CONTROLS, GAME_STATE } = require('./game');

// ─── Express Setup ────────────────────────────────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json());
app.use(authRouter);

// ─── HTTP + WebSocket Server ───────────────────────────────────────────────────
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// ─── DB Init ──────────────────────────────────────────────────────────────────
db.initDb();

// ─── Matchmaking Queues ───────────────────────────────────────────────────────
const queues = {
    bullet: [],
    blitz: [],
    rapid: []
};

const activeGames = new Map();

// ─── WebSocket Connections ────────────────────────────────────────────────────
wss.on('connection', (ws) => {
    console.log('New client connected');

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);

            // ── Join matchmaking queue ────────────────────────────────────────
            if (data.type === 'join_queue') {
                const tc = data.timeControl;
                if (!TIME_CONTROLS[tc]) return;

                // Remove from any existing queue
                Object.keys(queues).forEach(key => {
                    queues[key] = queues[key].filter(qws => qws !== ws);
                });

                // Store user data on the socket
                ws.user = data.user ? { ...data.user } : null;

                if (queues[tc].length > 0) {
                    const opponentWs = queues[tc].pop();

                    let opponentUser = opponentWs.user;
                    let currentUser = ws.user;

                    // Differentiate when same account joins from two tabs
                    if (opponentUser && currentUser && opponentUser.username === currentUser.username) {
                        currentUser = { ...currentUser, username: currentUser.username + ' (Guest)' };
                    }

                    const gameId = randomUUID();
                    const game = new Game(gameId, tc, opponentWs, ws, opponentUser, currentUser, db);
                    activeGames.set(gameId, game);
                    console.log(`Matched game ${gameId} [${tc}]`);
                } else {
                    queues[tc].push(ws);
                    ws.send(JSON.stringify({ type: 'waiting', timeControl: tc }));
                    console.log(`Client waiting in ${tc} queue`);
                }

                // ── Handle move ───────────────────────────────────────────────────
            } else if (data.type === 'move') {
                const game = activeGames.get(ws.gameId);
                if (game) {
                    game.handleMove(ws, data.from, data.to, data.promotion || null);
                }

                // ── Rematch: rejoin back to queue ─────────────────────────────────
            } else if (data.type === 'rematch_request') {
                const game = activeGames.get(ws.gameId);
                if (game) game.cleanup(activeGames);
                ws.send(JSON.stringify({ type: 'rejoining_queue' }));
            }

        } catch (e) {
            console.error('Error handling message:', e);
        }
    });

    ws.on('close', () => {
        console.log('Client disconnected');

        // Remove from queues
        Object.keys(queues).forEach(key => {
            queues[key] = queues[key].filter(qws => qws !== ws);
        });

        // Notify opponent and clean up game
        const game = activeGames.get(ws.gameId);
        if (game) {
            game.broadcast({ type: 'opponent_disconnected' });
            game.cleanup(activeGames);
        }
    });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = 8080;
server.listen(PORT, () => {
    console.log(`Server is listening on port ${PORT}`);
});
