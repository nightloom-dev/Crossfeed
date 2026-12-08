/**
 * Whose is what: the connected owner's own account, so the bars can lead back to it from
 * anywhere, and the owner of the account shown, so a visitor isn't offered an owner's
 * actions.
 */
import { findOwnerAccounts } from "@ballast/sdk";
import type { Address } from "@solana/kit";
import { useEffect, useState, useSyncExternalStore } from "react";
import { accountReading } from "./account.js";
import { rpc } from "./rpc.js";

/** Accounts found per owner. Only a find is kept: an owner without one may create it. */
const found = new Map<Address, Promise<Address | null>>();
/** Counts accounts created on this page, so the bars look again for their owner. */
let created = 0;
const listeners = new Set<() => void>();

/** `owner` has just created `account`: every bar that looks for it finds it now. */
export function rememberMine(owner: Address, account: Address): void {
  found.set(owner, Promise.resolve(account));
  created += 1;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function lookUp(owner: Address): Promise<Address | null> {
  const kept = found.get(owner);
  if (kept !== undefined) {
    return kept;
  }
  // Known limit: the owner's first account only. If owners have several, they need a choice.
  const lookup = findOwnerAccounts(rpc, owner).then(
    ([account]) => account ?? null,
    () => null,
  );
  found.set(owner, lookup);
  void lookup.then((account) => {
    if (account === null) {
      found.delete(owner);
    }
  });
  return lookup;
}

/** The account of `owner`, once it is found; `null` while looking, and if there is none. */
export function useMine(owner: Address | null): Address | null {
  const [mine, setMine] = useState<{ readonly owner: Address; readonly account: Address | null }>();
  const round = useSyncExternalStore(subscribe, () => created);
  useEffect(() => {
    // Looked up again after an account is created on this page.
    void round;
    if (owner === null) {
      return undefined;
    }
    let live = true;
    void lookUp(owner).then((account) => {
      if (live) {
        setMine({ owner, account });
      }
    });
    return () => {
      live = false;
    };
  }, [owner, round]);
  return owner !== null && mine?.owner === owner ? mine.account : null;
}

/**
 * Whose the account at `account` is to the connected wallet, once it is read: "owner" when
 * its owner is the wallet, "viewer" when not. `null` for the example and an account still
 * being read: until then it is neither the owner's to act in nor someone else's.
 */
export function useOwnership(
  account: Address | null,
  wallet: Address | null,
): "owner" | "viewer" | null {
  const [owner, setOwner] = useState<{ readonly account: Address; readonly owner: Address }>();
  useEffect(() => {
    if (account === null) {
      return undefined;
    }
    let live = true;
    accountReading(account).then(
      (reading) => {
        if (live && reading !== null) {
          setOwner({ account, owner: reading.account.owner });
        }
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [account]);
  if (account === null || owner?.account !== account) {
    return null;
  }
  return owner.owner === wallet ? "owner" : "viewer";
}
