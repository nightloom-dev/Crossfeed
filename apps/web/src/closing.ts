/**
 * Closing everything from the site (ADR 0013; `docs/ux/flows.md`, 8): the page runs the
 * command line tool's own run (`scripts/close-all`), with the connected wallet in place of
 * the keypair file and the page in place of the terminal. One reading, one planner and one
 * order of steps for both ways out; the site adds no step of its own.
 *
 * The run asks before every transaction, and the wallet asks again. Nothing is kept between
 * runs: a new run resumes from what the chain shows.
 */
import { Chain, closeAll, EXIT, type Phase, describe as worded } from "@ballast/close-all";
import { MAX_PRIORITY_PRICE } from "@ballast/sdk";
import type { Address } from "@solana/kit";
import { useEffect, useRef, useState } from "react";
import { forgetAccounts } from "./account.js";
import { rpc } from "./rpc.js";
import { signTransaction, WrongWallet } from "./wallet.js";

export interface Closing {
  /** `stopped`: the run waits for the owner, or for Phoenix longer than a page should. */
  readonly status: "idle" | "running" | "done" | "stopped" | "failed";
  /** What the run wrote, a line each, in the tool's own words but for the product's name. */
  readonly lines: readonly string[];
  /** What the run asks now: yes or no. */
  readonly question: string | null;
  /** How the run ended, in the tool's words. */
  readonly reason: string | null;
  /** The phase of the transaction the run asks about or sends now. */
  readonly phase: Phase | null;
  /** The phases a transaction landed for, each with its last signature. */
  readonly landed: Readonly<Partial<Record<Phase, string>>>;
  /** The question is whether to sign the next step; otherwise it is the tool's own. */
  readonly stepAsked: boolean;
  /** The owner answered no to a step: the run stopped there, as asked. */
  readonly byOwner: boolean;
  /** `next` came, and its question is still to be asked. */
  readonly asking: boolean;
  /** The wallet is asked to sign a step now. */
  readonly signing: boolean;
  /** The wallet's last request was refused: nothing was signed, and the step asks again. */
  readonly refused: boolean;
  /** The refusal was the page's: the wallet connected now isn't the owner. */
  readonly wrongWallet: boolean;
}

const IDLE: Closing = {
  status: "idle",
  lines: [],
  question: null,
  reason: null,
  phase: null,
  landed: {},
  stepAsked: false,
  byOwner: false,
  asking: false,
  signing: false,
  refused: false,
  wrongWallet: false,
};

/** The tool's reason when the owner said no to a transaction. */
const ANSWERED_NO = "stopped before the transaction, as you answered";

/** How long a run waits in a row on Phoenix before it hands back to the owner. */
const WAIT_MS = 60_000;

/** The tool says the code's working name; the site says the product's. */
const named = (text: string) => text.replaceAll("Ballast", "Crossfeed");

/** The page was left: the run ends where it waits. */
class Left extends Error {}

/**
 * The run that closes everything `owner` has in `account`: `start` begins or resumes it,
 * `answer` answers what it asks. It stops when the page is left: before a transaction it
 * was asking about, never between a signature and its sending.
 */
export function useClosing(owner: Address | undefined, account: Address | null) {
  const [closing, setClosing] = useState(IDLE);
  const pending = useRef<((yes: boolean) => void) | null>(null);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      pending.current?.(false);
    };
  }, []);

  // Left half-way, the hedge may be closed with the loan still open: the browser asks first.
  const running = closing.status === "running";
  useEffect(() => {
    if (!running) {
      return undefined;
    }
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [running]);

  const start = () => {
    if (owner === undefined || account === null || closing.status === "running") {
      return;
    }
    setClosing({ ...IDLE, status: "running" });
    const ended = (status: Closing["status"], reason: string) => {
      setClosing((now) => ({
        ...now,
        status,
        reason: named(reason),
        question: null,
        stepAsked: false,
        byOwner: reason.startsWith(ANSWERED_NO),
      }));
      // The account's screens read again: what they hold is from before the run.
      forgetAccounts();
    };
    closeAll(
      new Chain(rpc),
      {
        address: owner,
        // What the wallet is doing is the page's to say: asked to sign, or refused.
        sign: async (transaction) => {
          setClosing((now) => ({ ...now, signing: true, refused: false, wrongWallet: false }));
          try {
            return await signTransaction(transaction, owner);
          } catch (error) {
            setClosing((now) => ({
              ...now,
              refused: true,
              wrongWallet: error instanceof WrongWallet,
            }));
            throw error;
          } finally {
            setClosing((now) => ({ ...now, signing: false }));
          }
        },
      },
      account,
      { yes: false, wait: WAIT_MS, maxPriorityPrice: MAX_PRIORITY_PRICE },
      {
        write: (line) => {
          setClosing((now) => ({ ...now, lines: [...now.lines, named(line)] }));
        },
        ask: (question) =>
          left.current
            ? Promise.resolve(false)
            : new Promise<boolean>((resolve) => {
                pending.current = resolve;
                setClosing((now) => ({
                  ...now,
                  question: named(question),
                  // `next` came just before: this question is the step's.
                  stepAsked: now.phase !== null && now.asking,
                  asking: false,
                }));
              }),
        next: (phase) => {
          setClosing((now) => ({ ...now, phase, asking: true }));
        },
        landed: (phase, signature) => {
          setClosing((now) => ({ ...now, landed: { ...now.landed, [phase]: signature } }));
        },
        sleep: (ms) =>
          new Promise<void>((resolve, reject) => {
            setTimeout(() => {
              left.current ? reject(new Left()) : resolve();
            }, ms);
          }),
      },
    ).then(
      (outcome) => {
        ended(
          outcome.code === EXIT.done ? "done" : outcome.code === EXIT.owner ? "stopped" : "failed",
          outcome.reason,
        );
      },
      (error: unknown) => {
        if (!(error instanceof Left)) {
          ended("failed", worded(error));
        }
      },
    );
  };

  const answer = (yes: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    setClosing((now) => ({ ...now, question: null, stepAsked: false, refused: false }));
    resolve?.(yes);
  };

  return { closing, start, answer };
}
