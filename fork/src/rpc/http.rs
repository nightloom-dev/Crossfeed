//! HTTP/1.1 on a socket the caller binds: `POST` a JSON-RPC body, keep-alive, and the CORS a
//! browser asks for. Nothing else: the node is test infrastructure on loopback.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use super::Node;

/// The largest request body the server reads: a batch of transactions is far smaller.
const MAX_BODY: usize = 16 * 1024 * 1024;
/// The longest header line it reads.
const MAX_LINE: usize = 8 * 1024;

/// A request, as far as the server reads it.
struct Request {
    method: String,
    path: String,
    body: Vec<u8>,
    keep_alive: bool,
}

/// Serves `node` on `listener` until the listener fails: one thread per connection, one
/// request at a time on the node.
///
/// # Errors
///
/// What accepting a connection returns.
pub fn serve(node: Node, listener: &TcpListener) -> io::Result<()> {
    let node = Arc::new(Mutex::new(node));
    for stream in listener.incoming() {
        let stream = stream?;
        let node = Arc::clone(&node);
        thread::spawn(move || {
            // A connection that breaks is the client's business: the node stays.
            let _ = connection(&node, stream);
        });
    }
    Ok(())
}

fn connection(node: &Mutex<Node>, stream: TcpStream) -> io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut writer = stream;
    while let Some(request) = read_request(&mut reader)? {
        let (status, body) = match (request.method.as_str(), request.path.as_str()) {
            ("OPTIONS", _) => ("204 No Content", Vec::new()),
            ("GET", "/health") => ("200 OK", b"ok".to_vec()),
            ("POST", _) => {
                let answer = node
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .handle(&request.body);
                (
                    "200 OK",
                    serde_json::to_vec(&answer).map_err(io::Error::other)?,
                )
            }
            _ => ("405 Method Not Allowed", Vec::new()),
        };
        write!(
            writer,
            "HTTP/1.1 {status}\r\n\
             Content-Type: application/json\r\n\
             Content-Length: {}\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Access-Control-Allow-Methods: POST, GET, OPTIONS\r\n\
             Access-Control-Allow-Headers: *\r\n\
             Connection: {}\r\n\r\n",
            body.len(),
            if request.keep_alive {
                "keep-alive"
            } else {
                "close"
            },
        )?;
        writer.write_all(&body)?;
        writer.flush()?;
        if !request.keep_alive {
            break;
        }
    }
    Ok(())
}

/// The next request on the connection; `None` once the client closed it.
fn read_request(reader: &mut BufReader<TcpStream>) -> io::Result<Option<Request>> {
    let Some(start) = read_line(reader)? else {
        return Ok(None);
    };
    let mut parts = start.split_whitespace();
    let (Some(method), Some(path), version) = (parts.next(), parts.next(), parts.next()) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "a bad request line",
        ));
    };
    let mut length = 0_usize;
    let mut keep_alive = version != Some("HTTP/1.0");
    loop {
        let line = read_line(reader)?
            .ok_or_else(|| io::Error::new(io::ErrorKind::UnexpectedEof, "headers cut off"))?;
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        if name.eq_ignore_ascii_case("content-length") {
            length = value
                .parse()
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "a bad content length"))?;
        } else if name.eq_ignore_ascii_case("connection") {
            keep_alive = !value.eq_ignore_ascii_case("close");
        } else if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "the server reads bodies with a content length only",
            ));
        }
    }
    if length > MAX_BODY {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "a body too large",
        ));
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;
    Ok(Some(Request {
        method: method.to_owned(),
        path: path.to_owned(),
        body,
        keep_alive,
    }))
}

/// A line without its line break; `None` at the end of the stream.
fn read_line(reader: &mut BufReader<TcpStream>) -> io::Result<Option<String>> {
    let mut line = String::new();
    let read = reader.by_ref().take(MAX_LINE as u64).read_line(&mut line)?;
    if read == 0 {
        return Ok(None);
    }
    Ok(Some(line.trim_end_matches(['\r', '\n']).to_owned()))
}
