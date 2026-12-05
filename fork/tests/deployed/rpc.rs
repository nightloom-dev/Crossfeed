//! The fork as a JSON-RPC node (ADR 0018): what the SDK, the keeper and close-all call, in the
//! shapes mainnet's nodes answer, with the program's build deployed.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};

use ballast_fork::rpc::{Node, serve};
use ballast_fork::{Address, Instruction, Keypair, Signer as _};
use ballast_program::instruction::Tag;
use ballast_program::instructions::create_account::CreateAccountArgs;
use ballast_program::state::BallastAccount;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use solana_address_lookup_table_interface::instruction::{
    create_lookup_table, extend_lookup_table,
};
use solana_address_lookup_table_interface::state::LOOKUP_TABLE_META_SIZE;
use solana_message::{Hash, VersionedMessage, v0};
use solana_transaction::versioned::VersionedTransaction;

use crate::account::{Ballast, settings};
use crate::client::{Places, program};

/// The JLP mint, on mainnet and on the fork.
const JLP_MINT: &str = "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4";
/// `create_account` of the account's owner, with the default settings.
fn create(ballast: &Ballast) -> Instruction {
    let args = CreateAccountArgs {
        index: 0.into(),
        settings: settings(),
    };
    ballast.instruction(
        Tag::CreateAccount,
        &Places::new(),
        bytemuck::bytes_of(&args),
    )
}

/// A node over `ballast`'s fork, and the requests a client sends it.
struct Client {
    node: Node,
}

impl Client {
    fn of(ballast: &Ballast) -> Self {
        Self {
            node: Node::new(ballast.fork.clone()).unwrap(),
        }
    }

    /// The whole response to `method` with `params`.
    fn respond(&mut self, method: &str, params: &Value) -> Value {
        let request = json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params });
        let response = self.node.handle(request.to_string().as_bytes());
        assert_eq!(response["jsonrpc"], "2.0");
        assert_eq!(response["id"], 7);
        response
    }

    /// The result of `method`, which must succeed.
    fn call(&mut self, method: &str, params: &Value) -> Value {
        let response = self.respond(method, params);
        assert!(response.get("error").is_none(), "{method}: {response:#}");
        response["result"].clone()
    }

    /// The error `method` answers.
    fn error(&mut self, method: &str, params: &Value) -> Value {
        let response = self.respond(method, params);
        assert!(response.get("result").is_none(), "{method}: {response:#}");
        response["error"].clone()
    }

    fn blockhash(&mut self) -> Hash {
        let latest = self.call("getLatestBlockhash", &json!([]));
        hash(&latest["value"]["blockhash"])
    }

    /// The slot the next transaction lands in.
    fn slot(&mut self) -> u64 {
        self.slot_at("processed")
    }

    fn slot_at(&mut self, commitment: &str) -> u64 {
        self.call("getSlot", &json!([{ "commitment": commitment }]))
            .as_u64()
            .unwrap()
    }
}

fn hash(value: &Value) -> Hash {
    let bytes = bs58::decode(value.as_str().unwrap()).into_vec().unwrap();
    Hash::new_from_array(bytes.try_into().unwrap())
}

/// A v0 transaction of `instructions`, paid and signed by `payer`, in base64 as a client
/// sends it.
fn signed(payer: &Keypair, instructions: &[Instruction], blockhash: Hash) -> String {
    let message = v0::Message::try_compile(&payer.pubkey(), instructions, &[], blockhash).unwrap();
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::V0(message), &[payer]).unwrap();
    BASE64.encode(wincode::serialize(&transaction).unwrap())
}

/// The account's state as `getAccountInfo` returns it.
fn read_state(client: &mut Client, account: &Address) -> Option<BallastAccount> {
    let info = client.call(
        "getAccountInfo",
        &json!([account.to_string(), { "encoding": "base64" }]),
    );
    let value = &info["value"];
    if value.is_null() {
        return None;
    }
    assert_eq!(value["owner"], program().to_string());
    let data = BASE64.decode(value["data"][0].as_str().unwrap()).unwrap();
    Some(*bytemuck::from_bytes::<BallastAccount>(&data))
}

/// A transaction lands as on mainnet: the owner's `create_account` through `sendTransaction`,
/// then everything a client reads about it: its status, the transaction with its meta, the
/// owner's signatures, the account it made. Each landing moves the clock a slot.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_transaction_lands_and_reads_back_as_from_a_node() {
    let ballast = Ballast::new("rpc: lands");
    let mut client = Client::of(&ballast);
    assert_eq!(read_state(&mut client, &ballast.account), None);
    let slot = client.slot();

    let blockhash = client.blockhash();
    let wire = signed(&ballast.owner, &[create(&ballast)], blockhash);
    let signature = client.call(
        "sendTransaction",
        &json!([wire, { "encoding": "base64", "preflightCommitment": "confirmed" }]),
    );
    let signature = signature.as_str().unwrap().to_owned();
    assert_eq!(client.slot(), slot + 1, "a landed transaction moves a slot");

    let state = read_state(&mut client, &ballast.account).expect("the account exists");
    assert_eq!(state.owner, ballast.owner.pubkey().to_bytes());

    let statuses = client.call("getSignatureStatuses", &json!([[signature]]));
    let status = &statuses["value"][0];
    assert_eq!(status["slot"], slot);
    assert_eq!(status["err"], Value::Null);
    assert_eq!(status["status"], json!({ "Ok": null }));
    assert_eq!(status["confirmationStatus"], "finalized");

    let unsupported = client.error(
        "getTransaction",
        &json!([signature, { "encoding": "json" }]),
    );
    assert_eq!(
        unsupported["code"], -32015,
        "a v0 transaction needs the version asked for"
    );
    let transaction = client.call(
        "getTransaction",
        &json!([signature, { "encoding": "json", "maxSupportedTransactionVersion": 0 }]),
    );
    assert_eq!(transaction["slot"], slot);
    assert_eq!(transaction["version"], 0);
    let meta = &transaction["meta"];
    assert_eq!(meta["err"], Value::Null);
    assert_eq!(
        meta["loadedAddresses"],
        json!({ "writable": [], "readonly": [] })
    );
    let keys = transaction["transaction"]["message"]["accountKeys"]
        .as_array()
        .unwrap();
    assert_eq!(keys[0], ballast.owner.pubkey().to_string());
    let (pre, post) = (
        meta["preBalances"][0].as_u64().unwrap(),
        meta["postBalances"][0].as_u64().unwrap(),
    );
    let fee = meta["fee"].as_u64().unwrap();
    assert!(fee > 0);
    let rent = client.call(
        "getMinimumBalanceForRentExemption",
        &json!([size_of::<BallastAccount>()]),
    );
    assert_eq!(
        pre - post,
        fee + rent.as_u64().unwrap(),
        "the owner paid the fee and the rent"
    );
    let logs = meta["logMessages"].as_array().unwrap();
    assert!(
        logs.iter()
            .any(|line| line.as_str().unwrap().contains(&program().to_string()))
    );
    // The event the program emitted by self-CPI, where the SDK reads events.
    let inner = meta["innerInstructions"].as_array().unwrap();
    assert!(inner.iter().any(|group| {
        group["instructions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|called| {
                keys[usize::try_from(called["programIdIndex"].as_u64().unwrap()).unwrap()]
                    == program().to_string()
                    && called["stackHeight"] == 2
            })
    }));

    let listed = client.call(
        "getSignaturesForAddress",
        &json!([ballast.account.to_string(), { "limit": 10 }]),
    );
    assert_eq!(listed[0]["signature"], signature);
    assert_eq!(listed[0]["confirmationStatus"], "finalized");
    let accounts = client.call(
        "getProgramAccounts",
        &json!([program().to_string(), {
            "encoding": "base64",
            "filters": [
                { "dataSize": size_of::<BallastAccount>() },
                { "memcmp": { "offset": 0, "bytes": bs58::encode(&state_prefix(&state)).into_string() } },
            ],
        }]),
    );
    assert_eq!(accounts[0]["pubkey"], ballast.account.to_string());
}

/// The first bytes of the account's state, for a memcmp filter that finds it.
fn state_prefix(state: &BallastAccount) -> Vec<u8> {
    bytemuck::bytes_of(state).iter().take(8).copied().collect()
}

/// Preflight refuses as a node does: a failing transaction comes back as `-32002` with the
/// program's error and logs, and nothing lands. Sent past preflight, it lands, failed, with
/// its fee taken, and its status says why. A transaction sent twice is refused the second
/// time.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn preflight_refuses_and_a_failed_transaction_lands_with_its_fee() {
    let ballast = Ballast::new("rpc: refusals");
    let mut client = Client::of(&ballast);
    // `create_account` without its arguments: the program refuses it.
    let bare = ballast.instruction(Tag::CreateAccount, &Places::new(), &[]);
    let blockhash = client.blockhash();
    let wire = signed(&ballast.owner, &[bare], blockhash);
    let slot = client.slot();
    let refused = client.error("sendTransaction", &json!([wire, { "encoding": "base64" }]));
    assert_eq!(refused["code"], -32002, "{refused:#}");
    assert!(
        refused["data"]["err"]["InstructionError"].is_array(),
        "{refused:#}"
    );
    let logs = refused["data"]["logs"].as_array().unwrap();
    assert!(
        logs.iter()
            .any(|line| line.as_str().unwrap().contains(&program().to_string()))
    );
    assert_eq!(client.slot(), slot, "nothing landed");

    let signature = client.call(
        "sendTransaction",
        &json!([wire, { "encoding": "base64", "skipPreflight": true }]),
    );
    assert_eq!(client.slot(), slot + 1, "the failed transaction landed");
    let status = client.call("getSignatureStatuses", &json!([[signature]]));
    assert!(status["value"][0]["err"]["InstructionError"].is_array());
    let transaction = client.call(
        "getTransaction",
        &json!([signature, { "encoding": "json", "maxSupportedTransactionVersion": 0 }]),
    );
    let meta = &transaction["meta"];
    assert_eq!(
        meta["preBalances"][0].as_u64().unwrap() - meta["postBalances"][0].as_u64().unwrap(),
        meta["fee"].as_u64().unwrap(),
        "a failed transaction costs its fee"
    );

    let again = client.error("sendTransaction", &json!([wire, { "encoding": "base64" }]));
    assert_eq!(again["data"]["err"], "AlreadyProcessed");
}

/// A blockhash stays valid for 150 slots after it was handed out, however many transactions
/// land meanwhile, as on mainnet; past that, preflight answers `BlockhashNotFound`, and a
/// simulation may replace it with the latest.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_blockhash_is_valid_for_150_slots() {
    let ballast = Ballast::new("rpc: blockhash");
    let mut client = Client::of(&ballast);
    let latest = client.call("getLatestBlockhash", &json!([]));
    let blockhash = hash(&latest["value"]["blockhash"]);
    let slot = client.slot();
    assert_eq!(latest["value"]["lastValidBlockHeight"], slot + 150);
    let valid = |client: &mut Client| {
        client.call("isBlockhashValid", &json!([blockhash.to_string()]))["value"]
            .as_bool()
            .unwrap()
    };

    // 59 seconds are 147 slots: still valid.
    client.call("fork_warp", &json!([59]));
    assert!(valid(&mut client));
    let stranger = Keypair::new();
    client.call(
        "fork_airdrop",
        &json!([stranger.pubkey().to_string(), 1_000_000_000]),
    );
    let wire = signed(&ballast.owner, &[create(&ballast)], blockhash);
    let simulated = client.call(
        "simulateTransaction",
        &json!([wire, { "encoding": "base64" }]),
    );
    assert_eq!(simulated["value"]["err"], Value::Null, "{simulated:#}");

    client.call("fork_warp", &json!([2]));
    assert!(!valid(&mut client));
    let refused = client.error("sendTransaction", &json!([wire, { "encoding": "base64" }]));
    assert_eq!(refused["data"]["err"], "BlockhashNotFound");
    let simulated = client.call(
        "simulateTransaction",
        &json!([wire, { "encoding": "base64" }]),
    );
    assert_eq!(simulated["value"]["err"], "BlockhashNotFound");
    let replaced = client.call(
        "simulateTransaction",
        &json!([wire, {
            "encoding": "base64",
            "replaceRecentBlockhash": true,
            "accounts": { "encoding": "base64", "addresses": [ballast.account.to_string()] },
        }]),
    );
    assert_eq!(replaced["value"]["err"], Value::Null, "{replaced:#}");
    assert!(replaced["value"]["replacementBlockhash"]["blockhash"].is_string());
    let after = &replaced["value"]["accounts"][0];
    assert_eq!(
        after["owner"],
        program().to_string(),
        "the account as the simulation left it"
    );
    assert_eq!(
        read_state(&mut client, &ballast.account),
        None,
        "a simulation keeps nothing"
    );
}

/// A client makes its own lookup table, as `keeper table` does: with mainnet's lookup table
/// program, which the snapshot does not carry, from the slot the node calls finalized. A
/// validator's `SlotHashes` holds that slot and never the one it is processing, which the
/// program refuses.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_client_makes_a_lookup_table_from_a_finalized_slot() {
    let ballast = Ballast::new("rpc: lookup table");
    let mut client = Client::of(&ballast);
    let owner = ballast.owner.pubkey();
    let processed = client.slot();
    let finalized = client.slot_at("finalized");
    assert_eq!(finalized, processed - 1, "the latest complete slot");
    assert_eq!(client.slot_at("confirmed"), finalized);
    assert_eq!(
        client.call("getSlot", &json!([])),
        finalized,
        "finalized is the default"
    );

    let (create, _) = create_lookup_table(owner, owner, processed);
    let wire = signed(&ballast.owner, &[create], client.blockhash());
    let refused = client.call(
        "simulateTransaction",
        &json!([wire, { "encoding": "base64" }]),
    );
    assert_eq!(
        refused["value"]["err"],
        json!({ "InstructionError": [0, "InvalidInstructionData"] })
    );
    assert!(
        refused["value"]["logs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|line| line == &json!(format!("Program log: {processed} is not a recent slot"))),
        "{refused:#}"
    );

    let (create, table) = create_lookup_table(owner, owner, finalized);
    let extend = extend_lookup_table(table, owner, Some(owner), vec![ballast.account]);
    let wire = signed(&ballast.owner, &[create, extend], client.blockhash());
    client.call(
        "sendTransaction",
        &json!([wire, { "encoding": "base64", "preflightCommitment": "confirmed" }]),
    );
    let info = client.call(
        "getAccountInfo",
        &json!([table.to_string(), { "encoding": "base64" }]),
    );
    assert_eq!(
        info["value"]["owner"],
        "AddressLookupTab1e1111111111111111111111111"
    );
    let data = BASE64
        .decode(info["value"]["data"][0].as_str().unwrap())
        .unwrap();
    assert_eq!(&data[LOOKUP_TABLE_META_SIZE..], ballast.account.as_ref());
}

/// The cheats: a token balance a wallet's token account then holds, found by owner and mint;
/// lamports; a Phoenix trader registered and activated for an authority.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn the_cheats_set_what_the_clients_then_read() {
    let ballast = Ballast::new("rpc: cheats");
    let mut client = Client::of(&ballast);
    let wallet = Keypair::new().pubkey().to_string();
    client.call("fork_airdrop", &json!([wallet, 5_000_000_000_u64]));
    let balance = client.call("getBalance", &json!([wallet]));
    assert_eq!(balance["value"], 5_000_000_000_u64);

    let account = client.call("fork_setTokenBalance", &json!([wallet, JLP_MINT, 123_456]));
    let found = client.call(
        "getTokenAccountsByOwner",
        &json!([wallet, { "mint": JLP_MINT }, { "encoding": "base64" }]),
    );
    let found = found["value"].as_array().unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["pubkey"], account);
    let data = BASE64
        .decode(found[0]["account"]["data"][0].as_str().unwrap())
        .unwrap();
    assert_eq!(
        u64::from_le_bytes(data[64..72].try_into().unwrap()),
        123_456
    );
    let sliced = client.call(
        "getMultipleAccounts",
        &json!([[account, wallet], { "encoding": "base64", "dataSlice": { "offset": 64, "length": 8 } }]),
    );
    let amount = BASE64
        .decode(sliced["value"][0]["data"][0].as_str().unwrap())
        .unwrap();
    assert_eq!(amount, 123_456_u64.to_le_bytes());
    assert_eq!(sliced["value"][1]["space"], 0);

    let trader = client.call("fork_onboardTrader", &json!([ballast.account.to_string()]));
    let info = client.call("getAccountInfo", &json!([trader, { "encoding": "base64" }]));
    assert!(
        info["value"]["space"].as_u64().unwrap() > 0,
        "the trader account exists"
    );

    let slot = client.slot();
    client.call("fork_warp", &json!([3_600]));
    assert_eq!(client.slot(), slot + 9_000, "an hour is 9,000 slots");
    let error = client.error("noSuchMethod", &json!([]));
    assert_eq!(error["code"], -32601);
    let error = client.error("getAccountInfo", &json!([wallet]));
    assert_eq!(
        error["code"], -32602,
        "the fork answers in base64 only, and says so"
    );
}

/// The node over HTTP, as the clients reach it: a JSON-RPC body by `POST`, a browser's
/// preflight by `OPTIONS`, on one kept-alive connection.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn the_node_answers_over_http() {
    let ballast = Ballast::new("rpc: http");
    let node = Node::new(ballast.fork.clone()).unwrap();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let address = listener.local_addr().unwrap();
    std::thread::spawn(move || serve(node, &listener));

    let mut stream = TcpStream::connect(address).unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut exchange = |request: String| {
        stream.write_all(request.as_bytes()).unwrap();
        let mut status = String::new();
        reader.read_line(&mut status).unwrap();
        let mut length = 0;
        let mut cors = false;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let line = line.trim_end();
            if line.is_empty() {
                break;
            }
            let (name, value) = line.split_once(": ").unwrap();
            if name.eq_ignore_ascii_case("content-length") {
                length = value.parse().unwrap();
            }
            cors |= name == "Access-Control-Allow-Origin" && value == "*";
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        assert!(cors, "every answer allows a browser's page");
        (status.trim_end().to_owned(), body)
    };

    let (status, _) = exchange(
        "OPTIONS / HTTP/1.1\r\nHost: x\r\nAccess-Control-Request-Method: POST\r\n\r\n".to_owned(),
    );
    assert_eq!(status, "HTTP/1.1 204 No Content");
    let body = json!([
        { "jsonrpc": "2.0", "id": 1, "method": "getHealth" },
        { "jsonrpc": "2.0", "id": 2, "method": "getBalance", "params": [ballast.owner.pubkey().to_string()] },
    ])
    .to_string();
    let (status, answer) = exchange(format!(
        "POST / HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    ));
    assert_eq!(status, "HTTP/1.1 200 OK");
    let answer: Value = serde_json::from_slice(&answer).unwrap();
    assert_eq!(answer[0]["result"], "ok");
    assert!(answer[1]["result"]["value"].as_u64().unwrap() > 0);
}
