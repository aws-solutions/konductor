// SPDX-License-Identifier: Apache-2.0
//! A small HTTP/1.1 reader and writer for the canvas server. It handles what the contract needs and nothing else:
//! one request on a connection, a body that has a `Content-Length`, and a response that closes the connection.
//!
//! The contract is silent on the size of a request line and of the headers, so they are capped here. A request that
//! breaks a cap, or that this reader does not understand, is refused with `bad_request` and never read further.

use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::time::{Duration, Instant};

/// The longest request line, in bytes.
pub const MAX_REQUEST_LINE: usize = 8 * 1024;
/// The longest header block, request line included, in bytes.
pub const MAX_HEAD_BYTES: usize = 32 * 1024;
/// The most header lines.
pub const MAX_HEADERS: usize = 64;
/// The largest request body (the contract's 1 MiB).
pub const MAX_BODY_BYTES: usize = 1_048_576;
/// How much of a body that is too large is read and thrown away, so that the client can read its answer.
pub const MAX_DRAIN_BYTES: usize = 16 * MAX_BODY_BYTES;
/// How long the rest of a request is read and dropped after its answer.
pub const DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
/// How much of an answer is written by one call, so that the deadline is looked at between the pieces.
pub const WRITE_CHUNK_BYTES: usize = 64 * 1024;

/// Why a request could not be read.
#[derive(Debug, PartialEq, Eq)]
pub enum ReadError {
    /// Malformed, over a cap, or a feature this reader does not take (such as a chunked body).
    Bad,
    /// The peer was too slow, or went away.
    Gone,
}

/// A request line and headers. Header names are lower case.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
    /// Bytes already read that belong to the body.
    pub surplus: Vec<u8>,
}

impl Head {
    /// The value of a header that appears once. `Err` when it appears more than once.
    pub fn header(&self, name: &str) -> Result<Option<&str>, ()> {
        let mut found = self.headers.iter().filter(|(n, _)| n == name);
        let first = found.next().map(|(_, v)| v.as_str());
        if found.next().is_some() {
            return Err(());
        }
        Ok(first)
    }

    /// The declared body length: 0 without a `Content-Length`. A `Transfer-Encoding` or a length that is not a plain
    /// number, or that is given twice, is `Err`.
    pub fn content_length(&self) -> Result<usize, ReadError> {
        if self.headers.iter().any(|(n, _)| n == "transfer-encoding") {
            return Err(ReadError::Bad);
        }
        match self.header("content-length").map_err(|()| ReadError::Bad)? {
            None => Ok(0),
            Some(text) if !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()) => {
                // A value too long for a number is far over the cap, and the caller refuses it as too large.
                Ok(text.parse().unwrap_or(usize::MAX))
            }
            Some(_) => Err(ReadError::Bad),
        }
    }
}

/// Reads from `stream` until `deadline`.
fn read_some(
    stream: &mut TcpStream,
    buf: &mut [u8],
    deadline: Instant,
) -> Result<usize, ReadError> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(ReadError::Gone);
    }
    stream
        .set_read_timeout(Some(left))
        .map_err(|_| ReadError::Gone)?;
    match stream.read(buf) {
        Ok(0) => Err(ReadError::Gone),
        Ok(n) => Ok(n),
        Err(e) if e.kind() == io::ErrorKind::Interrupted => Ok(0),
        Err(_) => Err(ReadError::Gone),
    }
}

fn is_token(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// Reads the request line and the headers by `deadline`, of which a connection that sends nothing gets only
/// `first_byte_timeout`.
pub fn read_head(
    stream: &mut TcpStream,
    deadline: Instant,
    first_byte_timeout: Duration,
) -> Result<Head, ReadError> {
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    let end = loop {
        if let Some(at) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        // The request line must end within its own cap.
        let first_line = buf.iter().position(|&b| b == b'\n').unwrap_or(buf.len());
        if first_line > MAX_REQUEST_LINE || buf.len() > MAX_HEAD_BYTES {
            return Err(ReadError::Bad);
        }
        let until = if buf.is_empty() {
            deadline.min(Instant::now() + first_byte_timeout)
        } else {
            deadline
        };
        let n = read_some(stream, &mut chunk, until)?;
        buf.extend_from_slice(&chunk[..n]);
    };
    if end + 4 > MAX_HEAD_BYTES {
        return Err(ReadError::Bad);
    }
    let surplus = buf[end + 4..].to_vec();
    let text = std::str::from_utf8(&buf[..end]).map_err(|_| ReadError::Bad)?;
    let mut lines = text.split("\r\n");
    let line = lines.next().ok_or(ReadError::Bad)?;
    if line.len() > MAX_REQUEST_LINE {
        return Err(ReadError::Bad);
    }
    let mut parts = line.split(' ');
    let (method, target, version) = (parts.next(), parts.next(), parts.next());
    let (Some(method), Some(target), Some("HTTP/1.1"), None) =
        (method, target, version, parts.next())
    else {
        return Err(ReadError::Bad);
    };
    if !is_token(method) || target.is_empty() || target.bytes().any(|b| b <= b' ' || b == 0x7f) {
        return Err(ReadError::Bad);
    }
    let mut headers = Vec::new();
    for line in lines {
        if headers.len() >= MAX_HEADERS {
            return Err(ReadError::Bad);
        }
        // A folded line starts with white space, and a header with no colon is not one.
        let Some((name, value)) = line.split_once(':') else {
            return Err(ReadError::Bad);
        };
        if !is_token(name) || value.bytes().any(|b| (b < b' ' && b != b'\t') || b == 0x7f) {
            return Err(ReadError::Bad);
        }
        headers.push((
            name.to_ascii_lowercase(),
            value.trim_matches([' ', '\t']).to_string(),
        ));
    }
    Ok(Head {
        method: method.to_string(),
        target: target.to_string(),
        headers,
        surplus,
    })
}

/// Reads a body of `length` bytes, of which `head.surplus` may already be there.
pub fn read_body(
    stream: &mut TcpStream,
    head: &Head,
    length: usize,
    deadline: Instant,
) -> Result<Vec<u8>, ReadError> {
    let mut body = head.surplus.clone();
    if body.len() > length {
        // A second request pipelined behind this one is not served.
        body.truncate(length);
    }
    let mut chunk = [0u8; 16 * 1024];
    while body.len() < length {
        let want = (length - body.len()).min(chunk.len());
        let n = read_some(stream, &mut chunk[..want], deadline)?;
        body.extend_from_slice(&chunk[..n]);
    }
    Ok(body)
}

/// One response. `body` is sent as it is.
pub struct Response {
    pub status: u16,
    pub content_type: &'static str,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Content Too Large",
        422 => "Unprocessable Content",
        _ => "Internal Server Error",
    }
}

/// Writes `bytes` in pieces and gives up at `deadline`, so a client that reads slowly or not at all cannot keep the
/// connection (and its slot) for longer than the deadline.
fn write_until(stream: &mut TcpStream, bytes: &[u8], deadline: Instant) -> io::Result<()> {
    let mut sent = 0;
    while sent < bytes.len() {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        stream.set_write_timeout(Some(left))?;
        let end = bytes.len().min(sent + WRITE_CHUNK_BYTES);
        match stream.write(&bytes[sent..end]) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => sent += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Writes the response by `deadline`, and says whether all of it was written. The answer to a `HEAD` has the headers of
/// the answer to a `GET` and no body (`send_body` is false). The write side is closed after it.
pub fn respond(
    stream: &mut TcpStream,
    response: &Response,
    send_body: bool,
    deadline: Instant,
) -> bool {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        response.status,
        reason(response.status),
        response.content_type,
        response.body.len()
    );
    for (name, value) in &response.headers {
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    let sent = write_until(stream, head.as_bytes(), deadline)
        .and_then(|()| {
            if send_body {
                write_until(stream, &response.body, deadline)
            } else {
                Ok(())
            }
        })
        .and_then(|()| stream.flush());
    if sent.is_err() {
        return false;
    }
    let _ = stream.shutdown(Shutdown::Write);
    true
}

/// Reads the rest of what the client sends, up to a cap, and drops it: closing a socket with unread data resets the
/// connection, and the client could lose the answer it has just been sent.
pub fn drain_rest(stream: &mut TcpStream) {
    let deadline = Instant::now() + DRAIN_TIMEOUT;
    let mut chunk = [0u8; 16 * 1024];
    let mut total = 0;
    while total < MAX_DRAIN_BYTES {
        match read_some(stream, &mut chunk, deadline) {
            Ok(n) => total += n,
            Err(_) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        (server, client)
    }

    /// Runs `work` on a thread and waits for its answer for `wait`, so that a regression fails the test and does not
    /// hang it.
    fn within<T: Send + 'static>(
        wait: Duration,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = sender.send(work());
        });
        receiver.recv_timeout(wait).ok()
    }

    /// A client that does not read cannot keep the writer past its deadline. The write that blocks is given the time that
    /// is left, so it ends at the deadline and not at some longer timeout of its own.
    #[test]
    fn a_write_gives_up_at_its_deadline_when_the_peer_does_not_read() {
        let (mut server, client) = pair();
        let result = within(Duration::from_secs(5), move || {
            // More than the socket buffers of both ends can hold.
            let big = vec![0u8; 32 * 1024 * 1024];
            let started = Instant::now();
            let written = write_until(&mut server, &big, started + Duration::from_millis(150));
            (written, started.elapsed())
        });
        let (written, took) = result.expect("the write ended");
        assert!(written.is_err());
        assert!(took < Duration::from_millis(450), "{took:?}");
        drop(client);
    }

    /// The same deadline holds for the whole answer, not for each piece of it.
    #[test]
    fn an_answer_to_a_peer_that_never_reads_gives_up_at_its_deadline() {
        let (mut server, client) = pair();
        let response = Response {
            status: 200,
            content_type: "application/octet-stream",
            headers: Vec::new(),
            body: vec![0u8; 32 * 1024 * 1024],
        };
        let sent = within(Duration::from_secs(5), move || {
            respond(
                &mut server,
                &response,
                true,
                Instant::now() + Duration::from_millis(300),
            )
        });
        assert_eq!(sent, Some(false));
        drop(client);
    }

    /// A peer that reads a byte every little while makes progress, and still the answer ends at its deadline: the
    /// deadline is for the whole answer and not for each write.
    #[test]
    fn an_answer_to_a_peer_that_reads_one_byte_at_a_time_gives_up_at_its_deadline() {
        let (mut server, mut client) = pair();
        let reader = std::thread::spawn(move || {
            let mut byte = [0u8; 1];
            for _ in 0..40 {
                std::thread::sleep(Duration::from_millis(100));
                if client.read(&mut byte).unwrap_or(0) == 0 {
                    break;
                }
            }
        });
        let response = Response {
            status: 200,
            content_type: "application/octet-stream",
            headers: Vec::new(),
            body: vec![0u8; 32 * 1024 * 1024],
        };
        let started = Instant::now();
        let sent = within(Duration::from_secs(6), move || {
            respond(
                &mut server,
                &response,
                true,
                Instant::now() + Duration::from_millis(500),
            )
        });
        assert_eq!(sent, Some(false));
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
        let _ = reader.join();
    }

    /// A peer that reads 64 KiB every 100 ms frees room for each write, so no single write ever waits long. The deadline
    /// is for the whole answer, so the answer still ends at it: this tells it from a timeout per write, and from a write
    /// that has no deadline at all.
    #[test]
    fn an_answer_to_a_peer_that_keeps_reading_still_ends_at_its_deadline() {
        let (mut server, mut client) = pair();
        let reader = std::thread::spawn(move || {
            let mut chunk = vec![0u8; 64 * 1024];
            for _ in 0..30 {
                std::thread::sleep(Duration::from_millis(100));
                if client.read(&mut chunk).unwrap_or(0) == 0 {
                    break;
                }
            }
        });
        let response = Response {
            status: 200,
            content_type: "application/octet-stream",
            headers: Vec::new(),
            body: vec![0u8; 64 * 1024 * 1024],
        };
        let started = Instant::now();
        let sent = within(Duration::from_secs(10), move || {
            respond(
                &mut server,
                &response,
                true,
                Instant::now() + Duration::from_millis(500),
            )
        });
        assert_eq!(sent, Some(false));
        assert!(
            started.elapsed() < Duration::from_millis(1500),
            "{:?}",
            started.elapsed()
        );
        let _ = reader.join();
    }

    /// A connection that sends nothing is given up on after the first-byte time, however late the head deadline is.
    #[test]
    fn a_silent_connection_is_given_up_after_the_first_byte_time() {
        let (mut server, client) = pair();
        let started = Instant::now();
        let head = within(Duration::from_secs(5), move || {
            read_head(
                &mut server,
                Instant::now() + Duration::from_secs(60),
                Duration::from_millis(200),
            )
        });
        assert_eq!(head, Some(Err(ReadError::Gone)));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        drop(client);
    }

    /// A head that is begun and never finished is given up on at the head deadline.
    #[test]
    fn a_head_that_is_never_finished_is_given_up_at_the_head_deadline() {
        let (mut server, mut client) = pair();
        client.write_all(b"GET / HT").unwrap();
        let started = Instant::now();
        let head = within(Duration::from_secs(5), move || {
            read_head(
                &mut server,
                Instant::now() + Duration::from_millis(300),
                Duration::from_secs(60),
            )
        });
        assert_eq!(head, Some(Err(ReadError::Gone)));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn a_write_to_a_peer_that_reads_finishes() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        let reader = std::thread::spawn(move || {
            let mut all = Vec::new();
            client.read_to_end(&mut all).unwrap();
            all.len()
        });
        let data = vec![7u8; 3_000_000];
        write_until(&mut server, &data, Instant::now() + Duration::from_secs(10)).unwrap();
        drop(server);
        assert_eq!(reader.join().unwrap(), data.len());
    }
}
