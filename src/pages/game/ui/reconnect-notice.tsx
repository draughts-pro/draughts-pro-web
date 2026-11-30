import { translationsAtom } from "@/i18n";
import { useAtomValue } from "jotai";
import React, { useEffect, useState } from "react";
import { opponentDisconnectAtom } from "../utils/multiplayer-state";
import { gameStatusAtom } from "../utils/state";

const formatCountdown = (ms: number) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, "0")}`;
};

/** Shown under the opponent's card while they have dropped and the server is waiting for them. */
const ReconnectNotice: React.FC = () => {
  const t = useAtomValue(translationsAtom);
  const disconnect = useAtomValue(opponentDisconnectAtom);
  const gameStatus = useAtomValue(gameStatusAtom);
  const [now, setNow] = useState(() => Date.now());

  const reconnectBy = disconnect?.reconnectBy ?? null;

  useEffect(() => {
    if (reconnectBy === null) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 250);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [reconnectBy]);

  if (!disconnect || gameStatus !== "playing") return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="reconnect-notice hud-panel flex items-center gap-2.5 px-3.5 py-2"
    >
      <span aria-hidden className="reconnect-dot" />
      <span className="flex-1 min-w-0 text-sm font-bold leading-tight">{t.lobby.opponentDisconnected}</span>
      {reconnectBy !== null && (
        <span className="clock text-sm shrink-0" aria-hidden>
          {formatCountdown(reconnectBy - Math.max(now, disconnect.since))}
        </span>
      )}
    </div>
  );
};

export default ReconnectNotice;
