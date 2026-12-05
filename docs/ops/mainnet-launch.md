# Runbook: the first mainnet deployment, for the hackathon

How the program goes to mainnet for the submission (8 December 2026), and how the team checks it there with its own money. The decision is the owner's (`ballast-tech.md`, journal of 2026-12-05: «К подаче — основная сеть» and «Отложено до конца хакатона»). Keys, deployment and signatures are the humans' (ADR 0014); the agent changes the code and the documents.

**This is not ADR 0014's deployment.** The multisig, its time lock and the verifiable build come after the hackathon (plan 10.5, 2.7). Until then **one key the team holds can upgrade the program**, and the deployed bytes are checked against a local build, not a reproducible one. So no one but the team deposits until [program-upgrade.md](program-upgrade.md) has moved the authority to the multisig. Users must be told before they deposit. The beta limits (ADR 0015) are not in this deployment either (part B's ask, same journal entry).

**Status: rehearsed on a local validator.** Every `solana` command below ran on `solana-test-validator`, Agave 4.4.1, against the program's current SBF build (277,776 bytes), on 2026-12-05. The steps were deploy, read-back, dump comparison, authority handover, an upgrade through a buffer, and closing a stray buffer. Mainnet has not run them yet.

## Roles

| Role | Who | Holds |
|---|---|---|
| Key holder | A person on the team | The program's upgrade authority: a hardware wallet if there is one, else a key file kept offline. Also the program's keypair, needed once. |
| Deployer | Anyone on the team | A hot key that pays for the deployment, about 1.95 SOL, and nothing after. |
| Keeper operator | Anyone on the team | The keeper's hot key and the machine it runs on. |
| Agent | — | Code and documents only. Never a key. |

## What you need

- **Agave CLI 4.4.1**, the version `make sbf` builds with. `make sbf` installs it under `.cache/sbf/agave-v4.4.1/solana-release/bin/`; put that on `PATH`, or use another install of the same version.
- **A mainnet RPC of your own** (`$URL`). The first deployment sends about 280 transactions, and the public endpoint limits them.
- **SOL:**
  - **Deployer: 1.95 SOL** was enough in the rehearsal. 1.9345 SOL stays in the program's data account as rent until the program is closed. The program account takes 0.0011 SOL, and fees about 0.0015 SOL. The buffer's rent passes through the deployment and is not spent.
  - **Re-measure on the build you deploy**: `solana rent $((size + 45)) -u $URL`. The program has grown since part B's estimate of 1.89 SOL for 272,032 bytes.
  - **Keeper key: 0.1 SOL** or more: the lookup table's rent (under 0.02 SOL, kept for good) and fees.

`$PROGRAM_ID` is the program's address and `$URL` the RPC. `holder` stands for the key holder's signer: `usb://ledger`, or the key file's path.

## 1. The program's address — the key holder

1. Make the program's keypair on the key holder's own machine, offline if possible, and write down the seed phrase:
   ```bash
   solana-keygen new -o ballast-program-keypair.json
   ```
   A recognisable address is optional: `solana-keygen grind --starts-with Ba11:1`. Base58 has no `l`, hence `Ba11`.
2. Send the team **only** the public key: `solana-keygen pubkey ballast-program-keypair.json`. The keypair never goes into the repository, a chat, CI or the agent's session.

The keypair signs once, at the first deployment. After that only the upgrade authority matters.

## 2. The code with that address — the agent and part B

1. The agent sets the address in `declare_id!` (`programs/ballast/src/lib.rs`). It then rebuilds (`make sbf`), regenerates the vectors and the references (`make vectors`), updates the tests that quote the address, and pushes.
2. Part B sets the program and event-authority constants in `packages/sdk/src/core.ts` from the vectors, and the strings in its two tests.
3. CI is green on that commit.

The program checks its own ID at run time (threat model T-61). A build with another ID refuses every instruction, so it cannot be deployed by mistake and still work.

## 3. The build

On the commit from step 2, on a Linux x86-64 machine:

```bash
make sbf
```

```bash
sha256sum target/deploy/ballast_program.so
```

Write the hash and the commit into the release notes. Without the verifiable build, the hash shows only that the bytes on chain are the bytes built here.

> **`target/deploy/ballast_program-keypair.json` is not the program's key.** `cargo build-sbf` makes a random one there. `solana program deploy` uses that file when `--program-id` is left out, and the program would then land at a random address and refuse everything. Always pass `--program-id`.

## 4. Deploy — the deployer

```bash
solana program deploy target/deploy/ballast_program.so --program-id ballast-program-keypair.json -k deployer.json -u $URL --use-rpc --with-compute-unit-price 10000 --max-sign-attempts 20
```

- `--use-rpc` sends the buffer's writes through your RPC. `--with-compute-unit-price` sets the priority fee, in micro-lamports per compute unit. If writes stall, raise it and run again.
- The deployer is the upgrade authority until step 6. The program's keypair signs only here.
- **If the deployment stops halfway**, the buffer keeps its rent. The CLI prints a seed phrase for the buffer's key ("Recover the intermediate account's ephemeral keypair file…"). You have two choices:
  - **Resume:** `solana-keygen recover -o buffer.json`, then the same command with `--buffer buffer.json`. Resuming was not rehearsed.
  - **Give it up:** `solana program show --buffers -k deployer.json -u $URL`, then `solana program close <buffer> -k deployer.json -u $URL`. The rent comes back; this was rehearsed.

## 5. Check what landed

```bash
solana program show $PROGRAM_ID -k deployer.json -u $URL
```

Check what it prints:
- the owner is `BPFLoaderUpgradeab1e11111111111111111111111`;
- the authority is the deployer;
- the data length is the build's size in bytes.

`show` wants a keypair even to read: `-k` gives it one.

```bash
solana program dump $PROGRAM_ID dumped.so -k deployer.json -u $URL
```

```bash
cmp dumped.so target/deploy/ballast_program.so && echo "on chain == build"
```

In the rehearsal the dump equalled the build byte for byte.

## 6. Hand the upgrade authority to the key holder

```bash
solana program set-upgrade-authority $PROGRAM_ID --new-upgrade-authority holder -k deployer.json -u $URL
```

**The new authority signs too.** Do not add `--skip-new-upgrade-authority-signer-check`: that flag is for the multisig's vault, which cannot sign. Without it, a mistyped address fails instead of losing the program for good.

Then run `solana program show $PROGRAM_ID` again: the authority is now the key holder. The deployer's key holds nothing but leftover SOL.

Do not deploy with `--final`. A program no one can upgrade cannot be fixed; close-all still works, but a bug would stay.

## 7. The keeper — the keeper operator

Follow [`apps/keeper/README.md`](../../apps/keeper/README.md) ("Run", "Container"), with mainnet's values:

1. **A new hot key** for the keeper, with 0.1 SOL.
2. **`keeper.json`:**
   - `programAddress` is `$PROGRAM_ID`. Set it explicitly even once the SDK's default matches.
   - `table.markets` lists the order books the accounts trade. Its default is none, so the table would miss them. The order books are `PHOENIX_ORDERBOOKS` in `packages/sdk/src/venues/phoenix.ts`:
     ```json
     "table": { "markets": ["71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2", "AXFz1MuzMUBHi5UKJuK3FDCQ73o3rSzubGU2mPr4LLU7", "9u7aqptdRFbsnnoHtjK13E5JkeM14EW5fAKTRPidVF88"] }
     ```
     These are the SOL, BTC and ETH order books.
3. **Make the table once** with `keeper table`, then put the address it prints in `lookupTable`.
4. **Run the container.** For part B's notifier the status must be reachable (journal, part B's ask 3):
   - `http.host` is `0.0.0.0`;
   - port 9464 is published behind a reverse proxy with TLS;
   - give part B the URL for `KEEPER_URL`.

   `/accounts/{address}`, `/health` and `/metrics` tell nothing the chain does not.
5. **Leave `watch.multisig` empty:** there is none yet. The watch still alerts when the program is redeployed.

## 8. The first account — the team's own money

1. Open a small account from the site (part B). One lot of each hedge needs about 200–300 dollars of JLP; one BTC lot is 0.0001 BTC (part B's estimate, same journal entry).
2. Read the account with close-all, which sends nothing:
   ```bash
   node scripts/close-all/dist/main.js plan --owner <wallet> --url $URL
   ```
3. The keeper's `/accounts/<account>` shows the account, in band.
4. **Rehearse the way out before the demo:** open a second, tiny account and close it with close-all `run` (`scripts/close-all/README.md`). It is the one path that must work without the team, so see it work on mainnet once.

## If something goes wrong

- **Owners leave with close-all.** It needs no server or keeper, only an RPC. Incidents follow [incident-response.md](incident-response.md).
- **To ship a fix**, upgrade through a buffer, so the key holder signs one transaction. This was rehearsed.
  1. The deployer writes the buffer:
     ```bash
     solana program write-buffer target/deploy/ballast_program.so -k deployer.json -u $URL --use-rpc --with-compute-unit-price 10000
     ```
     It prints `<buffer>`.
  2. The deployer hands the buffer to the key holder:
     ```bash
     solana program set-buffer-authority <buffer> --new-buffer-authority <key holder's address> -k deployer.json -u $URL
     ```
  3. Check the buffer, while it is still easy to close:
     ```bash
     solana program dump <buffer> buffer.so -k deployer.json -u $URL
     ```
     Then `cmp buffer.so target/deploy/ballast_program.so`.
  4. The key holder upgrades:
     ```bash
     solana program upgrade <buffer> $PROGRAM_ID --upgrade-authority holder -k deployer.json -u $URL
     ```
     The buffer's rent returns to the fee payer.
  5. Then step 5 again.

  If the fix changes what the keeper decodes, upgrade the keeper first (program-upgrade.md, "Ready"). If the new build is larger than the old, extend the program first:
  ```bash
  solana program extend $PROGRAM_ID <more bytes> -k deployer.json -u $URL
  ```
  The extend step was not rehearsed.

## After the hackathon

A person on the team, not the agent, takes these up (`ballast-plan.md`, "После хакатона"):
- the upgrade authority moves from the key holder to the multisig's vault ([program-upgrade.md](program-upgrade.md), "Once: the first deployment", steps 4–7);
- the deployed program is checked against the verifiable build;
- the beta limits (ADR 0015) are deployed.
