/**
 * A wallet that signs on its own after a moment, or refuses when the facilitator says
 * so, and a transaction's way from signature to confirmation. Nothing is sent anywhere.
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** Where a transaction is (docs/ux/design-system.md, "Статус транзакции"). */
export type TxPhase = "idle" | "awaitingSignature" | "rejected" | "sent" | "confirmed";

/** How long the pretend wallet and network take, in milliseconds. */
const SIGNING = 1_400;
const LANDING = 900;

export interface Transaction {
  readonly phase: TxPhase;
  /** Asks the wallet to sign; `onConfirmed` runs once the transaction lands. */
  send(onConfirmed: () => void, onSent?: () => void): void;
  reset(): void;
}

export function useTransaction(walletRejects: boolean): Transaction {
  const [phase, setPhase] = useState<TxPhase>("idle");
  const timers = useRef<number[]>([]);
  useEffect(
    () => () => {
      for (const timer of timers.current) {
        window.clearTimeout(timer);
      }
    },
    [],
  );
  const later = useCallback((delay: number, run: () => void) => {
    timers.current.push(window.setTimeout(run, delay));
  }, []);
  const send = useCallback(
    (onConfirmed: () => void, onSent?: () => void) => {
      setPhase("awaitingSignature");
      later(SIGNING, () => {
        if (walletRejects) {
          setPhase("rejected");
          return;
        }
        setPhase("sent");
        onSent?.();
        later(LANDING, () => {
          setPhase("confirmed");
          onConfirmed();
        });
      });
    },
    [later, walletRejects],
  );
  const reset = useCallback(() => setPhase("idle"), []);
  return { phase, send, reset };
}
