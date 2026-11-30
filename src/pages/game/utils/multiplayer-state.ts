import { atom } from "jotai";
import { preferencesAtom } from "../../settings/utils/preferences";
import { variants } from "../../settings/utils/variants";
import type { GameRoom, GameVariant, PieceColor } from "./multiplayer";

export interface MultiplayerGameState {
  isMultiplayer: boolean;
  room: GameRoom | null;
  playerId: string | null;
  playerColor: PieceColor | null;
  opponentName: string | null;
}

export const multiplayerGameStateAtom = atom<MultiplayerGameState>({
  isMultiplayer: false,
  room: null,
  playerId: null,
  playerColor: null,
  opponentName: null,
});

export const isMyTurnAtom = atom((get) => {
  const mpState = get(multiplayerGameStateAtom);
  if (!mpState.isMultiplayer || !mpState.room) return true;
  return mpState.room.currentTurn === mpState.playerColor;
});

/**
 * The variant the current game is played with. In multiplayer this is the room's
 * variant, so both players use the same rules and board regardless of their own
 * saved settings; otherwise it is the local preference.
 */
export const activeVariantKeyAtom = atom<GameVariant>((get) => {
  const mpState = get(multiplayerGameStateAtom);
  const roomVariant = mpState.room?.variant;
  if (mpState.isMultiplayer && roomVariant && roomVariant in variants) {
    return roomVariant;
  }
  return get(preferencesAtom).variant;
});

export const activeVariantAtom = atom((get) => variants[get(activeVariantKeyAtom)]);

/**
 * Set while the opponent has dropped mid-game. `since` is when we learned of it;
 * `reconnectBy` is when the server will end the game if they haven't come back
 * (null when unknown).
 */
export const opponentDisconnectAtom = atom<{ since: number; reconnectBy: number | null } | null>(null);
