import type { variants } from '@/pages/settings/utils/variants';
import { io, Socket } from 'socket.io-client';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8000';

export type PieceColor = 'dark' | 'light';
export type GameVariant = keyof typeof variants;
export type GameStatus = 'waiting' | 'playing' | 'finished';

export interface Position {
  row: number;
  col: number;
}

export interface Piece {
  color: PieceColor;
  isKing: boolean;
}

export interface MoveData {
  from: Position;
  from_pos?: Position;
  to: Position;
  captures?: Position[];
}

export interface Player {
  id: string;
  name: string;
  color: PieceColor;
  isReady: boolean;
  isConnected: boolean;
  disconnectedAt?: string;
}

export interface GameRoom {
  id: string;
  players: Player[];
  board: (Piece | null)[][] | null;
  currentTurn: PieceColor;
  status: GameStatus;
  variant: GameVariant;
  createdAt: string;
  winner: PieceColor | null;
}

interface PendingMove {
  roomId: string;
  playerId: string;
  move: MoveData;
  newBoard: (Piece | null)[][];
  nextTurn: PieceColor;
  moverColor: PieceColor;
}

class MultiplayerService {
  private socket: Socket | null = null;
  private connected: boolean = false;
  private reconnectCallbacks = new Set<() => void>();
  private resyncCallbacks = new Set<() => void>();
  private pendingMove: PendingMove | null = null;
  private movesInFlight = 0;

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.socket?.connected) {
        this.connected = true;
        resolve();
        return;
      }

      // Reuse the existing socket so listeners registered on it are kept.
      if (this.socket) {
        const socket = this.socket;
        const onConnect = () => {
          socket.off('connect_error', onError);
          resolve();
        };
        const onError = (error: Error) => {
          socket.off('connect', onConnect);
          reject(error);
        };
        socket.once('connect', onConnect);
        socket.once('connect_error', onError);
        socket.connect();
        return;
      }

      const socket = io(BACKEND_URL, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
      });
      this.socket = socket;

      let initialConnect = true;

      socket.on('connect', () => {
        this.connected = true;
        if (initialConnect) {
          initialConnect = false;
          resolve();
          return;
        }
        // A reconnect gives the socket a new id, so the server no longer has it
        // in the game room and broadcasts are missed until we rejoin.
        this.reconnectCallbacks.forEach((cb) => cb());
      });

      socket.on('connect_error', (error) => {
        if (initialConnect) reject(error);
      });

      socket.on('disconnect', () => {
        this.connected = false;
      });
    });
  }

  /** Called whenever the socket reconnects after a drop. */
  onReconnect(callback: () => void) {
    this.reconnectCallbacks.add(callback);
    return () => {
      this.reconnectCallbacks.delete(callback);
    };
  }

  /** Called when local and server state may have diverged (e.g. a move failed to send). */
  onResyncNeeded(callback: () => void) {
    this.resyncCallbacks.add(callback);
    return () => {
      this.resyncCallbacks.delete(callback);
    };
  }

  /** True while a move is being sent; a resync then could undo the local move. */
  hasMoveInFlight(): boolean {
    return this.movesInFlight > 0;
  }

  /**
   * Resend a move that never reached the server, if the server still thinks it
   * is the mover's turn. Returns true if a move was resent.
   */
  async flushPendingMove(serverTurn: PieceColor): Promise<boolean> {
    const pending = this.pendingMove;
    if (!pending) return false;
    this.pendingMove = null;
    if (serverTurn !== pending.moverColor) return false;
    const result = await this.makeMove(
      pending.roomId,
      pending.playerId,
      pending.move,
      pending.newBoard,
      pending.nextTurn,
      pending.moverColor
    );
    return result.success;
  }

  clearPendingMove() {
    this.pendingMove = null;
  }

  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
      this.connected = false;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  async createRoom(
    playerId: string,
    playerName: string,
    variant: GameVariant
  ): Promise<{ success: boolean; roomId?: string; room?: GameRoom; error?: string }> {
    return this.emitWithAck('createRoom', { playerId, playerName, variant });
  }

  async joinRoom(
    roomId: string,
    playerId: string,
    playerName: string
  ): Promise<{ success: boolean; room?: GameRoom; error?: string }> {
    return this.emitWithAck('joinRoom', { roomId, playerId, playerName });
  }

  async setPlayerReady(
    roomId: string,
    playerId: string,
    ready: boolean
  ): Promise<{ success: boolean; error?: string }> {
    return this.emitWithAck('playerReady', { roomId, playerId, ready });
  }

  async makeMove(
    roomId: string,
    playerId: string,
    move: MoveData,
    newBoard: (Piece | null)[][],
    nextTurn: PieceColor,
    moverColor: PieceColor
  ): Promise<{ success: boolean; error?: string }> {
    this.movesInFlight++;
    try {
      const result = await this.emitWithAck('makeMove', {
        roomId,
        playerId,
        move,
        newBoard,
        nextTurn,
      });
      if (!result?.success) {
        // Server rejected the move: our board is out of sync with the server.
        this.pendingMove = null;
        this.requestResync();
      }
      return result ?? { success: false, error: 'No response' };
    } catch (error) {
      // Not connected or timed out: keep the move to resend once reconnected.
      this.pendingMove = { roomId, playerId, move, newBoard, nextTurn, moverColor };
      this.requestResync();
      return { success: false, error: (error as Error).message };
    } finally {
      this.movesInFlight--;
    }
  }

  private requestResync() {
    this.resyncCallbacks.forEach((cb) => cb());
  }

  async endGame(
    roomId: string,
    winner: PieceColor | null,
    reason: string
  ): Promise<{ success: boolean; error?: string }> {
    return this.emitWithAck('gameOver', { roomId, winner, reason });
  }

  async leaveRoom(
    roomId: string,
    playerId: string
  ): Promise<{ success: boolean; error?: string }> {
    return this.emitWithAck('leaveRoom', { roomId, playerId });
  }

  onPlayerJoined(callback: (data: { room: GameRoom }) => void) {
    this.socket?.on('playerJoined', callback);
  }

  onPlayerReadyUpdate(callback: (data: { room: GameRoom }) => void) {
    this.socket?.on('playerReadyUpdate', callback);
  }

  onGameStart(callback: (data: { room: GameRoom }) => void) {
    this.socket?.on('gameStart', callback);
  }

  onMoveMade(
    callback: (data: {
      move: MoveData;
      board: (Piece | null)[][];
      currentTurn: PieceColor;
      playerId: string;
    }) => void
  ) {
    this.socket?.on('moveMade', callback);
  }

  onGameEnded(callback: (data: { winner: PieceColor | null; reason: string }) => void) {
    this.socket?.on('gameEnded', callback);
  }

  onPlayerLeft(callback: (data: { room: GameRoom; playerId: string }) => void) {
    this.socket?.on('playerLeft', callback);
  }

  onPlayerDisconnected(callback: (data: { playerId: string; graceSeconds?: number }) => void) {
    this.socket?.on('playerDisconnected', callback);
  }

  onPlayerReconnected(callback: (data: { room: GameRoom; player: Player }) => void) {
    this.socket?.on('playerReconnected', callback);
  }

  offPlayerJoined() {
    this.socket?.off('playerJoined');
  }

  offPlayerReadyUpdate() {
    this.socket?.off('playerReadyUpdate');
  }

  offGameStart() {
    this.socket?.off('gameStart');
  }

  offMoveMade() {
    this.socket?.off('moveMade');
  }

  offGameEnded() {
    this.socket?.off('gameEnded');
  }

  offPlayerLeft() {
    this.socket?.off('playerLeft');
  }

  offPlayerDisconnected() {
    this.socket?.off('playerDisconnected');
  }

  offPlayerReconnected() {
    this.socket?.off('playerReconnected');
  }

  // Every server ack has this shape; callers narrow it to the fields they expect.
  private emitWithAck<T extends { success: boolean; error?: string }>(
    event: string,
    data: Record<string, unknown>
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.socket || !this.socket.connected) {
        reject(new Error('Socket not connected'));
        return;
      }

      const timer = setTimeout(() => {
        reject(new Error('Request timeout'));
      }, 10000);

      this.socket.emit(event, data, (response: T) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
  }
}

export const multiplayerService = new MultiplayerService();
