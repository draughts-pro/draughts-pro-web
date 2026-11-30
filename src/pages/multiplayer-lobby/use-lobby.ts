import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import type { GameRoom } from "../game/utils/multiplayer";
import { multiplayerService } from "../game/utils/multiplayer";
import { preferencesAtom } from "../settings/utils/preferences";

export default function useLobby() {
    const navigate = useNavigate();
    const { roomId } = useParams<{ roomId?: string }>();
  const preferences = useAtomValue(preferencesAtom);

  const [mode, setMode] = useState<"menu" | "create" | "join">("menu");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playerName, setPlayerName] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [room, setRoom] = useState<GameRoom | null>(null);
  const [playerId] = useState(() => {
    const savedId = localStorage.getItem("checkers_playerId");
    if (savedId) return savedId;
    const newId = `player_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    localStorage.setItem("checkers_playerId", newId);
    return newId;
  });

  // The latest room, readable from cleanup code that runs after the last render.
  const roomRef = useRef<GameRoom | null>(null);
  roomRef.current = room;
  // Set when the game starts: the lobby closes then, but the player must stay in the room.
  const gameStartingRef = useRef(false);

  useEffect(() => {
    const connectToServer = async () => {
      try {
        await multiplayerService.connect();
      } catch {
        setError("Failed to connect to server. Please try again.");
      }
    };

    connectToServer();

    // If roomId is present in URL and we're not already in a room, pre-fill and switch to join mode
    if (roomId && !roomRef.current) {
      setRoomCode(roomId.toUpperCase());
      setMode("join");
    }
  }, [roomId]);

  // Leaving the lobby page (back button, menu link, closing the route) while
  // waiting in a room frees the seat on the server.
  useEffect(() => {
    return () => {
      const currentRoom = roomRef.current;
      if (currentRoom && !gameStartingRef.current) {
        multiplayerService
          .leaveRoom(currentRoom.id, playerId)
          .catch((err) => console.error("Error leaving room:", err));
      }
    };
  }, [playerId]);

  useEffect(() => {
    multiplayerService.onPlayerJoined((data) => {
      setRoom(data.room);
    });
    multiplayerService.onPlayerReconnected((data) => {
      setRoom(data.room);
    });
    multiplayerService.onPlayerReadyUpdate((data) => {
      setRoom(data.room);
    });
    multiplayerService.onGameStart((data) => {
      gameStartingRef.current = true;
      navigate(`/multiplayer-game/${data.room.id}`, {
        state: { room: data.room, playerId },
      });
    });
    multiplayerService.onPlayerLeft((data) => {
      setRoom(data.room);
    });

    return () => {
      multiplayerService.offPlayerJoined();
      multiplayerService.offPlayerReconnected();
      multiplayerService.offPlayerReadyUpdate();
      multiplayerService.offGameStart();
      multiplayerService.offPlayerLeft();
    };
  }, [navigate, playerId]);

  const handleCreateRoom = async () => {
    if (!playerName.trim()) {
      setError("Please enter your name");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const result = await multiplayerService.createRoom(
        playerId,
        playerName,
        preferences.variant
      );

      if (result.success && result.room) {
        setRoom(result.room);
        setMode("create");
      } else {
        setError(result.error || "Failed to create room");
      }
    } catch {
      setError("Failed to create room. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleJoinRoom = async () => {
    if (!playerName.trim()) {
      setError("Please enter your name");
      return;
    }

    if (!roomCode.trim() || roomCode.length !== 6) {
      setError("Please enter a valid 6-character room code");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const result = await multiplayerService.joinRoom(
        roomCode.toUpperCase(),
        playerId,
        playerName
      );

      if (result.success && result.room) {
        setRoom(result.room);
        setMode("join");
      } else {
        setError(result.error || "Failed to join room");
      }
    } catch {
      setError("Failed to join room. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleToggleReady = async () => {
    if (!room) return;

    const player = room.players.find((p) => p.id === playerId);
    if (!player) return;

    setLoading(true);
    try {
      await multiplayerService.setPlayerReady(
        room.id,
        playerId,
        !player.isReady
      );
    } catch {
      setError("Failed to update ready status");
    } finally {
      setLoading(false);
    }
  };

  const handleLeaveRoom = async () => {
    if (!room) return;

    try {
      await multiplayerService.leaveRoom(room.id, playerId);
      setRoom(null);
      setMode("menu");
      setRoomCode("");
    } catch (err) {
      console.error("Error leaving room:", err);
    }
  };

  const handleBack = () => {
    if (room) {
      handleLeaveRoom();
    } else {
      navigate("/");
    }
    };
    
    return {
        mode,
        loading,
        error,
        playerName,
        setPlayerName,
        roomCode,
        setRoomCode,
        room,
        playerId,
        handleCreateRoom,
        handleJoinRoom,
        handleToggleReady,
        handleLeaveRoom,
        handleBack
    }
}
