import { useAtomValue, useSetAtom } from "jotai";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import Game from "../game";
import {
  applyOpponentMoveActionAtom,
  newGameActionAtom,
  syncFromRoomActionAtom,
} from "../game/utils/actions";
import type { GameRoom } from "../game/utils/multiplayer";
import { multiplayerService } from "../game/utils/multiplayer";
import { multiplayerGameStateAtom, opponentDisconnectAtom } from "../game/utils/multiplayer-state";
import { soundManager } from "../game/utils/sounds";
import {
  currentTurnAtom,
  gameEndReasonAtom,
  gameStatusAtom,
  type GameEndReason,
  winnerAtom,
} from "../game/utils/state";

// While waiting on the opponent, re-check the server this often in case a move event was missed.
const WATCHDOG_INTERVAL_MS = 8000;

interface LocationState {
  room: GameRoom;
  playerId: string;
}

const MultiplayerGame: React.FC = () => {
  const { roomId } = useParams<{ roomId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const setMultiplayerState = useSetAtom(multiplayerGameStateAtom);
  const applyOpponentMove = useSetAtom(applyOpponentMoveActionAtom);
  const newGame = useSetAtom(newGameActionAtom);
  const setGameStatus = useSetAtom(gameStatusAtom);
  const setWinner = useSetAtom(winnerAtom);
  const setGameEndReason = useSetAtom(gameEndReasonAtom);
  const syncFromRoom = useSetAtom(syncFromRoomActionAtom);
  const setOpponentDisconnect = useSetAtom(opponentDisconnectAtom);
  const currentTurn = useAtomValue(currentTurnAtom);
  const gameStatus = useAtomValue(gameStatusAtom);

  const sessionRef = useRef<{ roomId: string; playerId: string; playerName: string; color: string } | null>(null);
  const syncingRef = useRef(false);
  const [sessionReady, setSessionReady] = useState(false);

  const resync = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || syncingRef.current) return;
    if (multiplayerService.hasMoveInFlight()) return;
    syncingRef.current = true;
    try {
      await multiplayerService.connect();
      // joinRoom also puts this socket back into the server-side room after a reconnect.
      const result = await multiplayerService.joinRoom(
        session.roomId,
        session.playerId,
        session.playerName
      );
      if (!result.success || !result.room) return;
      if (await multiplayerService.flushPendingMove(result.room.currentTurn)) return;
      if (multiplayerService.hasMoveInFlight()) return;
      syncFromRoom(result.room);
    } catch (error) {
      console.warn("Resync failed:", error);
    } finally {
      syncingRef.current = false;
    }
  }, [syncFromRoom]);

  useEffect(() => {
    const state = location.state as LocationState;

    if (!state || !state.room || !state.playerId) {
      navigate("/multiplayer");
      return;
    }

    const { room, playerId } = state;
    const player = room.players.find((p) => p.id === playerId);

    if (!player) {
      navigate("/multiplayer");
      return;
    }

    const validateAndSetup = async () => {
      try {
        const playerName = player.name || "Player";
        await multiplayerService.connect();
        const result = await multiplayerService.joinRoom(room.id, playerId, playerName);
        
        if (!result.success) {
          console.log("Failed to rejoin room:", result.error);
          navigate("/");
          return;
        }
        
        const validatedRoom = result.room!;
        const validatedOpponent = validatedRoom.players.find((p) => p.id !== playerId);

        setMultiplayerState({
          isMultiplayer: true,
          room: validatedRoom,
          playerId,
          playerColor: player.color,
          opponentName: validatedOpponent?.name || "Opponent",
        });

        newGame();
        multiplayerService.clearPendingMove();
        sessionRef.current = { roomId: room.id, playerId, playerName, color: player.color };
        setSessionReady(true);
        // If the game was already under way (e.g. page reload), pick up the server's position.
        syncFromRoom(validatedRoom);
      } catch (error) {
        console.error("Error validating game session:", error);
        navigate("/");
      }
    };

    validateAndSetup();

    multiplayerService.onMoveMade((data) => {
      console.log("Move received:", data);
      
      if (data.playerId === playerId) return;
      setOpponentDisconnect(null);

      // Handle both 'from' and 'from_pos' due to Python Pydantic serialization
      const from = data.move.from || data.move.from_pos;
      applyOpponentMove({
        from: from,
        to: data.move.to,
        board: data.board,
        currentTurn: data.currentTurn,
        captures: data.move.captures || [],
      });
    });

    multiplayerService.onGameEnded((data) => {
      console.log("Game ended:", data);
      setOpponentDisconnect(null);
      
      setGameStatus(data.winner === player.color ? "won" : "lost");
      setWinner(data.winner);
      setGameEndReason(data.reason as GameEndReason);
      
      if (data.winner === player.color) {
        soundManager.playWin();
      } else {
        soundManager.playLose();
      }
    });

    multiplayerService.onPlayerLeft((data) => {
      console.log("Player left:", data);
    });

    multiplayerService.onPlayerDisconnected((data) => {
      if (data.playerId === playerId) return;
      const since = Date.now();
      setOpponentDisconnect({
        since,
        reconnectBy: data.graceSeconds ? since + data.graceSeconds * 1000 : null,
      });
    });

    multiplayerService.onPlayerReconnected((data) => {
      if (data.player?.id === playerId) return;
      setOpponentDisconnect(null);
    });

    const offReconnect = multiplayerService.onReconnect(() => void resync());
    const offResyncNeeded = multiplayerService.onResyncNeeded(() => {
      // Let the in-flight send settle before asking the server for its state.
      setTimeout(() => void resync(), 1500);
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") void resync();
    };
    const onOnline = () => void resync();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);

    return () => {
      sessionRef.current = null;
      setSessionReady(false);
      offReconnect();
      offResyncNeeded();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      multiplayerService.clearPendingMove();
      multiplayerService.offMoveMade();
      multiplayerService.offGameEnded();
      multiplayerService.offPlayerLeft();
      multiplayerService.offPlayerDisconnected();
      multiplayerService.offPlayerReconnected();
      setOpponentDisconnect(null);

      if (roomId && playerId) {
          multiplayerService.leaveRoom(roomId, playerId).catch(console.error);
      }

      setMultiplayerState({
        isMultiplayer: false,
        room: null,
        playerId: null,
        playerColor: null,
        opponentName: null,
      });
    };
  }, [
    roomId,
    location.state,
    navigate,
    setMultiplayerState,
    setOpponentDisconnect,
    applyOpponentMove,
    newGame,
    resync,
    setGameEndReason,
    setGameStatus,
    setWinner,
    syncFromRoom,
  ]);

  // Watchdog: while it's the opponent's turn, periodically confirm with the server
  // so a missed move event can't leave both players stuck.
  useEffect(() => {
    if (!sessionReady || gameStatus !== "playing") return;
    const session = sessionRef.current;
    if (!session || currentTurn === session.color) return;
    const id = setInterval(() => void resync(), WATCHDOG_INTERVAL_MS);
    return () => clearInterval(id);
  }, [sessionReady, currentTurn, gameStatus, resync]);

  return <Game />;
};

export default MultiplayerGame;
