# Runbook: the first mainnet deployment, for the hackathon

How the program went to mainnet for the hackathon's submission, and how the team checks it there with its own money; also the record of that deployment. Keys, deployments and signatures stay with people on the team, never in CI or on a server (ADR 0014).

**This is not ADR 0014's deployment.** The multisig handover, its time lock and the verifiable build are still pending ("Still pending", below). Until they are done, **one key the team holds can upgrade the program**, at once and without notice, and the deployed bytes are checked against a local build, not a reproducible one. Owners must be told that before they deposit. Nothing in the program limits who deposits or how much: the beta's limits and invitations (ADR 0015) are not in this deployment.

**Status: deployed on mainnet on 2026-12-06 (steps 1–6), upgraded the same day ("To ship a fix"). The keeper (step 7), the indexer and the Telegram notifier run against mainnet.**

| | |
|---|---|
| Program | `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp` |
| Program data | `D817sJ5tEkXSPmW68GWvRtNbnBmAcfLCRi6SAAMDzGnw` |
| Event authority | `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` |
| Build | commit `0230d45`, 277,768 bytes, sha256 `f34774936878563030fb76473916c013a17c635522bd3fe982cbf77e65fd8516`; the dump equals it |
| Deployed | slot 478,234,808, transaction `5wfGb9KXdufo85GvS3e1bQoHenbheUixgEzUTunFp3YaBa8iCANSs3W1FfWHSnNURiMTYKijiQH3V8YzVeXXXeUX` |
| Upgraded | 2026-12-06: commit `5b263e9` (klend's flags leave no room to borrow, a dust debt is repaid whole), 284,104 bytes, sha256 `0cff717cdddfeadb112ff8834322fdff81859d0f163959eb6283ca0239de4593`. Extended by 10,240 bytes first, to 288,008; slot 478,282,695, transaction `5i4PCfD8Ne8CjrcyWBMNhD6TdheuWa8RNef67Q7WfYXfg8xM2QTdyLMAJjTBt4ocBnJujRhUQGMoHCNMAGHcyoBS`. The buffer's dump and the program's first 284,104 bytes equal the build; the rest is zeros. Cost: 0.052 SOL of rent for the extend and about 0.002 of fees |
| Upgrade authority | `HDfhfv1PsokDS3ZtG5gd46evJDtQGDxRQubSnxowGKog`, the key holder's key file |
| Cost | 1.4146 SOL: 1.4119 of rent in the program data, 0.0008 in the program account, about 0.002 of fees |

Before that, every `solana` command below was rehearsed on `solana-test-validator`, Agave 4.4.1: on 2026-12-05 with every feature active, and on 2026-12-06 with mainnet's features (`--clone-feature-set`), the extend among them. The commands below are the ones that worked on mainnet; the first tries that did not are under their steps.

## Roles

| Role | Who | Holds |
|---|---|---|
| Key holder | A person on the team | The program's upgrade authority: a hardware wallet if there is one, else a key file kept offline. Also the program's keypair, needed once. |
| Deployer | Anyone on the team | A hot key that pays for the deployment, about 1.65 SOL, and nothing after. |
| Keeper operator | Anyone on the team | The keeper's hot key and the machine it runs on. |

## What you need

- **Agave CLI 4.4.1**, the version `make sbf` builds with. `make sbf` installs it under `.cache/sbf/agave-v4.4.1/solana-release/bin/`; put that on `PATH`, or use another install of the same version. **Check `solana --version` in the shell you deploy from:** a `source ~/.bashrc` put a system CLI 3.1.10 first again, and it refuses the build before sending anything: `ELF error: Detected sbpf_version required by the executable which are not enabled`.
- **An RPC** (`$URL`). The public endpoint (`-u mainnet-beta`) was enough: without `--use-rpc` the writes go to the leaders, and the RPC only serves blockhashes and statuses. A provider's free tier (Alchemy's) answered `429 Too Many Requests` once the writes went through it.
- **SOL:**
  - **Deployer: 1.65 SOL.** Mainnet's rent is 5,080 lamports a byte; the local validator's default, 6,960, made the rehearsal's figures a third higher. 1.4119 SOL stays in the program's data account as rent until the program is closed, 0.0008 SOL in the program account, and the fees are about 0.002 SOL. The buffer's rent passes through the deployment and is not spent.
  - **Why 1.65 and not 1.42:** before it sends, the CLI checks the balance as if every one of its 292 transactions used 1.4M compute units. At `--with-compute-unit-price 500000` that asks 0.21 SOL above the rent, at 1,000,000 it asks 0.41 and refuses with `insufficient funds`. The writes then use about 2,670 compute units each.
  - **Re-measure on the build you deploy**: `solana rent $((size + 45)) -u $URL`.
  - **Keeper key: 0.1 SOL** or more: the lookup table's rent (under 0.02 SOL, kept for good) and fees.

`$PROGRAM_ID` is the program's address and `$URL` the RPC. `holder` stands for the key holder's signer: `usb://ledger`, or the key file's path.

## 1. The program's address — the key holder

1. Make the program's keypair on the key holder's own machine, offline if possible, and write down the seed phrase:
   ```bash
   solana-keygen new -o ballast-program-keypair.json
   ```
   A recognisable address is optional: `solana-keygen grind --starts-with Ba11:1`. Base58 has no `l`, hence `Ba11`.
2. Send the team **only** the public key: `solana-keygen pubkey ballast-program-keypair.json`. The keypair never goes into the repository, a chat, CI or a shared machine.

The keypair signs once, at the first deployment. After that only the upgrade authority matters.

## 2. The code with that address — a developer

1. Set the address in `declare_id!` (`programs/ballast/src/lib.rs`). Rebuild (`make sbf`), regenerate the vectors and the references (`make vectors`), and update the tests that quote the address.
2. Set the program and event-authority constants in `packages/sdk/src/core.ts` (`BALLAST_PROGRAM_ADDRESS`, `EVENT_AUTHORITY_ADDRESS`) from the vectors (`programs/ballast/vectors/instructions.json`), and the documents that quote the old address (`git grep` it).
3. Push. CI is green on that commit.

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
solana program deploy target/deploy/ballast_program.so --program-id ballast-program-keypair.json -k deployer.json -u $URL --with-compute-unit-price 500000 --max-sign-attempts 20
```

This is the command that landed, from the key holder's machine with the deployer's key beside the program's: the program's keypair then never moves.

- **The writes go to the leaders**, not through the RPC. The first try sent them through Alchemy's free tier with `--use-rpc` and a price of 10,000: about 1% landed before each blockhash expired.
- **`--with-compute-unit-price`** is the priority fee, in micro-lamports per compute unit. The CLI sets each write's compute limit by simulation, about 2,670 units, so 500,000 costs about 1,300 lamports a write, 0.0018 SOL in all; 10,000 was too little to land. Mind the balance check under "What you need" before raising it.
- The deployer is the upgrade authority until step 6. The program's keypair signs only here.
- **If the deployment stops halfway**, the buffer keeps its rent, and the next try needs that rent again. When the CLI gives up, it prints a seed phrase for the buffer's key ("Recover the intermediate account's ephemeral keypair file…"); stopped with Ctrl+C, it prints nothing. The seed phrase goes into no chat. You have two choices:
  - **Resume:** `solana-keygen recover -o buffer.json`, then the same command with `--buffer buffer.json`. The CLI writes only the chunks the buffer does not hold yet. Resuming was not rehearsed.
  - **Give it up:** `solana program show --buffers -k deployer.json -u mainnet-beta`, then `solana program close <buffer> -k deployer.json -u mainnet-beta`. The rent comes back; this ran on mainnet. The deployer, the buffer's authority, signs it: the seed phrase is not needed. Run the two commands one at a time: the buffer's address goes in place of `<buffer>`, which the shell would otherwise read as a redirection. A free tier may refuse `--buffers` with a 429; the public endpoint answers it.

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

On mainnet the dump equalled the build byte for byte. That holds while the program's data is the build's length: after an extend, or a deployment with `--max-len`, the dump carries zeros past the build, and `cmp` stops at the build's end. Compare that much, then check the rest is zeros:

```bash
cmp -n $(stat -c %s target/deploy/ballast_program.so) dumped.so target/deploy/ballast_program.so
```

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
4. **Run the container.** The notifier reads the keeper's endpoints (`KEEPER_URL`, `services/notifier/README.md`), so they must be reachable:
   - `http.host` is `0.0.0.0`;
   - port 9464 is published behind a reverse proxy with TLS;
   - the proxy's URL is the notifier's `KEEPER_URL`.

   `/accounts/{address}`, `/health` and `/metrics` tell nothing the chain does not.
5. **Leave `watch.multisig` empty:** there is none yet. The watch still alerts when the program is redeployed.

## 8. The first account — the team's own money

1. Open a small account from the site. One lot of each hedge needs about 200–300 dollars of JLP; one BTC lot is 0.0001 BTC (`apps/preflight/src/main.ts`, `apps/web/test/hedge.test.ts`).
2. Read the account with close-all, which sends nothing:
   ```bash
   node scripts/close-all/dist/main.js plan --owner <wallet> --url $URL
   ```
3. The keeper's `/accounts/<account>` shows the account, in band.
4. **Rehearse the way out:** open a second, tiny account and close it with close-all `run` (`scripts/close-all/README.md`). It is the one path that must work without the team, so see it work on mainnet once.

## If something goes wrong

- **Owners leave with close-all.** It needs no server or keeper, only an RPC. Incidents follow [incident-response.md](incident-response.md).
- **To ship a fix**, upgrade through a buffer, so the key holder signs one transaction. This was rehearsed.
  1. The deployer writes the buffer. It needs the buffer's rent, about 1.42 SOL, back at step 4, and the CLI's balance check asks 0.21 SOL more ("What you need"): about 1.65 SOL, as for the first deployment.
     ```bash
     solana program write-buffer target/deploy/ballast_program.so -k deployer.json -u $URL --with-compute-unit-price 500000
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
  On mainnet an extend adds 10,240 bytes at least (SIMD-0431): a smaller one fails with `ExtendProgram requires a minimum of 10240 additional bytes`. 10,240 bytes cost 0.052 SOL of rent. The deployer pays and signs alone: `ExtendProgramChecked`, which would ask the upgrade authority's signature, is not active on mainnet. Rehearsed on 2026-12-06 with mainnet's features. After an extend, step 5 compares with `cmp -n`.

## Still pending

- The verifiable build: the verifier's configuration, a build CI reproduces, and an upgrade to it ([program-upgrade.md](program-upgrade.md), "Once: the first deployment").
- The multisig: its members, threshold and time lock (ADR 0014), then the handover of the upgrade authority from the key holder to its vault (the same section, steps 4 to 7), and `watch.multisig` set in the keepers.
- The verification written on chain and submitted to OtterSec ([program-upgrade.md](program-upgrade.md), "After the upgrade", step 3).
- The beta's limits and invitations (ADR 0015, proposed), if the team adopts them.
- The canary account ([canary.md](canary.md)).
