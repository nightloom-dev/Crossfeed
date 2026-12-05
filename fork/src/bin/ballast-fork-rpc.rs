//! `ballast-fork-rpc`: the fork as a JSON-RPC node on loopback (ADR 0018), for clients that
//! speak RPC: the SDK, the keeper, close-all, the site.
//!
//! ```text
//! ballast-fork-rpc [--port PORT] [--deploy ADDRESS=PROGRAM.so]...
//! ```
//!
//! It loads the snapshot `make fork-snapshot` fetched, deploys each program given, and prints
//! `listening on http://127.0.0.1:PORT` once it answers. Port 0 picks a free one.

use std::net::{Ipv4Addr, TcpListener};
use std::process::ExitCode;

use ballast_fork::rpc::{Node, serve};
use ballast_fork::{Address, Fork};

/// Mainnet's RPC port, so that a client's default for a local node finds this one.
const DEFAULT_PORT: u16 = 8899;

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ballast-fork-rpc: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let mut port = DEFAULT_PORT;
    let mut programs = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = |name: &str| args.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "--port" => {
                port = value("--port")?
                    .parse()
                    .map_err(|_| "--port takes a port number".to_owned())?;
            }
            "--deploy" => {
                let given = value("--deploy")?;
                let (address, path) = given
                    .split_once('=')
                    .ok_or_else(|| "--deploy takes ADDRESS=PROGRAM.so".to_owned())?;
                let address = bs58::decode(address)
                    .into_vec()
                    .ok()
                    .and_then(|bytes| <[u8; 32]>::try_from(bytes).ok())
                    .map(Address::new_from_array)
                    .ok_or_else(|| format!("{address} is not an address"))?;
                programs.push((address, path.to_owned()));
            }
            "--help" | "-h" => {
                println!("ballast-fork-rpc [--port PORT] [--deploy ADDRESS=PROGRAM.so]...");
                return Ok(());
            }
            other => return Err(format!("unknown argument {other}; see --help")),
        }
    }

    let mut fork = Fork::mainnet().map_err(|error| error.to_string())?;
    for (address, path) in &programs {
        let elf = std::fs::read(path).map_err(|error| format!("{path}: {error}"))?;
        fork.deploy(*address, &elf)
            .map_err(|error| error.to_string())?;
    }
    let node = Node::new(fork).map_err(|error| error.to_string())?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
        .map_err(|error| format!("port {port}: {error}"))?;
    let bound = listener.local_addr().map_err(|error| error.to_string())?;
    println!("listening on http://{bound}");
    serve(node, &listener).map_err(|error| error.to_string())
}
