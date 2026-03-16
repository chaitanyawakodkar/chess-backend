const { Chess } = require('chess.js');
const WebSocket = require('ws');
var EloRank = require('elo-rank');
var elo = new EloRank(15);
const TIME_CONTROLS = {
    bullet: 60000,
    blitz: 180000,
    rapid: 600000
};

const GAMESTATE = Object.freeze({
    IN_PROGRESS: 'IN_PROGRESS',
    WHITE_WON: 'WHITE_WON',
    BLACK_WON: 'BLACK_WON',
    DRAW: 'DRAW'
});

/**
 * Simple Elo rating update.
 * K=32, expected score based on rating difference.
 * Returns [newWhiteRating, newBlackRating]
 */
function calcElo(whiteRating, blackRating, result) {
    var expectedScoreWhite = elo.getExpected(whiteRating, blackRating);
    var expectedScoreBlack = elo.getExpected(blackRating, whiteRating);
    if (result === GAMESTATE.WHITE_WON) {
        var newWhiteRating = elo.updateRating(expectedScoreWhite, 1, whiteRating);
        var newBlackRating = elo.updateRating(expectedScoreBlack, 0, blackRating);
    } else if (result === GAMESTATE.BLACK_WON) {
        var newWhiteRating = elo.updateRating(expectedScoreWhite, 0, whiteRating);
        var newBlackRating = elo.updateRating(expectedScoreBlack, 1, blackRating);
    } else {
        var newWhiteRating = elo.updateRating(expectedScoreWhite, 0.5, whiteRating);
        var newBlackRating = elo.updateRating(expectedScoreBlack, 0.5, blackRating);
    }
    return [newWhiteRating, newBlackRating];
}

class Game {
    /**
     * @param {string} id
     * @param {string} timeControl
     * @param {WebSocket} whiteWs
     * @param {WebSocket} blackWs
     * @param {object} whiteUser - { id, username, rating }
     * @param {object} blackUser - { id, username, rating }
     * @param {object} db - db module with query() and updateRating()
     */
    constructor(id, timeControl, whiteWs, blackWs, whiteUser, blackUser, db) {
        this.gameId = id;
        this.timeControl = timeControl;
        this.chess = new Chess();
        this.whiteWs = whiteWs;
        this.blackWs = blackWs;
        this.whiteremtime = TIME_CONTROLS[timeControl];
        this.blackremtime = TIME_CONTROLS[timeControl];
        this.gameState = GAMESTATE.IN_PROGRESS;
        this.timerInterval = null;
        this.db = db;

        this.whiteUser = whiteUser;
        this.blackUser = blackUser;

        this.whiteWs.gameId = id;
        this.whiteWs.color = 'white';
        this.blackWs.gameId = id;
        this.blackWs.color = 'black';

        this.init();
    }

    init() {
        console.log(`[Game ${this.gameId}] White: ${this.whiteUser?.username} (id=${this.whiteUser?.id}), Black: ${this.blackUser?.username} (id=${this.blackUser?.id})`);

        this.sendToPlayer(this.whiteWs, {
            type: 'init',
            color: 'white',
            whiteremtime: this.whiteremtime,
            blackremtime: this.blackremtime,
            gameState: this.gameState,
            timeControl: this.timeControl,
            board: this.getBoard(),
            opponent: this.blackUser
        });

        this.sendToPlayer(this.blackWs, {
            type: 'init',
            color: 'black',
            whiteremtime: this.whiteremtime,
            blackremtime: this.blackremtime,
            gameState: this.gameState,
            timeControl: this.timeControl,
            board: this.getBoard(),
            opponent: this.whiteUser
        });

        this.startTimer();
    }

    sendToPlayer(ws, data) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(data));
        }
    }

    broadcast(data) {
        this.sendToPlayer(this.whiteWs, data);
        this.sendToPlayer(this.blackWs, data);
    }

    startTimer() {
        if (this.timerInterval) return;
        this.timerInterval = setInterval(() => {
            if (this.gameState !== GAMESTATE.IN_PROGRESS) return;

            if (this.chess.turn() === 'w') {
                this.whiteremtime -= 1000;
            } else {
                this.blackremtime -= 1000;
            }

            this.broadcast({ type: 'time', whiteremtime: this.whiteremtime, blackremtime: this.blackremtime });

            if (this.whiteremtime <= 0) {
                this.endGame(GAMESTATE.BLACK_WON, 'timeout');
            } else if (this.blackremtime <= 0) {
                this.endGame(GAMESTATE.WHITE_WON, 'timeout');
            }
        }, 1000);
    }

    stopTimer() {
        if (this.timerInterval) {
            clearInterval(this.timerInterval);
            this.timerInterval = null;
        }
    }

    getBoard() {
        return this.chess.board().map(row =>
            row.map(cell => (cell ? (cell.color === 'w' ? cell.type.toUpperCase() : cell.type.toLowerCase()) : ''))
        );
    }

    async endGame(result, reason = 'normal') {
        this.gameState = result;
        this.stopTimer();

        // Update ratings in the database
        if (this.whiteUser?.id && this.blackUser?.id) {
            try {
                // Fetch LIVE ratings from DB (not stale client values) based on timeControl
                const whiteRating = await this.db.getUserRating(this.whiteUser.id, this.timeControl) || 600;
                const blackRating = await this.db.getUserRating(this.blackUser.id, this.timeControl) || 600;

                const [newWhiteRating, newBlackRating] = calcElo(whiteRating, blackRating, result);

                await this.db.updateRating(this.whiteUser.id, newWhiteRating, this.timeControl);
                await this.db.updateRating(this.blackUser.id, newBlackRating, this.timeControl);
                console.log(`[Game ${this.gameId}] Ratings updated [${this.timeControl}]: ${this.whiteUser.username} ${whiteRating}->${newWhiteRating}, ${this.blackUser.username} ${blackRating}->${newBlackRating}`);

                // Notify players of their updated rating
                this.sendToPlayer(this.whiteWs, { type: 'rating_update', newRating: newWhiteRating, format: this.timeControl });
                this.sendToPlayer(this.blackWs, { type: 'rating_update', newRating: newBlackRating, format: this.timeControl });
            } catch (err) {
                console.error(`[Game ${this.gameId}] Failed to update ratings:`, err);
            }
        } else {
            console.warn(`[Game ${this.gameId}] Skipping rating update — missing user IDs. whiteUser:`, JSON.stringify(this.whiteUser), 'blackUser:', JSON.stringify(this.blackUser));
        }

        if (reason === 'timeout') {
            this.broadcast({ type: 'timeout', gameState: result });
        }
    }

    handleMove(ws, from, to, promotion = null) {
        if (this.gameState !== GAMESTATE.IN_PROGRESS) return;
        if ((this.chess.turn() === 'w' && ws.color !== 'white') || (this.chess.turn() === 'b' && ws.color !== 'black')) {
            ws.send(JSON.stringify({ type: 'error', message: 'Not your turn' }));
            return;
        }

        try {
            const move = this.chess.move({ from, to, promotion: promotion || undefined });
            if (move) {
                let newState = GAMESTATE.IN_PROGRESS;
                if (this.chess.isCheckmate()) {
                    newState = (this.chess.turn() === 'b') ? GAMESTATE.WHITE_WON : GAMESTATE.BLACK_WON;
                } else if (this.chess.isGameOver()) {
                    newState = GAMESTATE.DRAW;
                }

                this.broadcast({
                    type: 'move',
                    from,
                    to,
                    promotion,
                    gameState: newState,
                    turn: this.chess.turn(),
                    whiteremtime: this.whiteremtime,
                    blackremtime: this.blackremtime,
                    board: this.getBoard()
                });

                if (newState !== GAMESTATE.IN_PROGRESS) {
                    this.endGame(newState).catch(err => {
                        console.error(`[Game ${this.gameId}] endGame error:`, err);
                    });
                }
            }
        } catch (e) {
            ws.send(JSON.stringify({ type: 'error', message: 'Invalid move: ' + e.message }));
        }
    }

    cleanup(activeGames) {
        this.stopTimer();
        if (activeGames) activeGames.delete(this.gameId);
    }
}

module.exports = { Game, GAMESTATE, TIME_CONTROLS };
