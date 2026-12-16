// SPDX-License-Identifier: Apache-2.0

use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use workflow_core::json::Json;

use crate::helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// The page

#[test]
fn the_page_carries_a_policy_header_with_frame_ancestors() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200);
    let policy = reply
        .header("content-security-policy")
        .expect("a CSP header");
    assert!(policy.contains("frame-ancestors 'none'"), "{policy}");
    assert!(policy.contains("default-src 'self'"), "{policy}");
    assert_eq!(reply.header("x-konductor-api"), Some("1"));
    assert_eq!(reply.header("cache-control"), Some("no-store"));
    assert!(reply.header("set-cookie").is_none());
    assert!(reply.header("access-control-allow-origin").is_none());
}

#[test]
fn the_page_serves_its_files_and_nothing_outside_its_folder() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    assert_eq!(call(&f, "GET", "/assets/app.js", None).status, 200);
    for path in [
        "/../canvas-outside.txt",
        "/%2e%2e/canvas-outside.txt",
        "/assets/../../canvas-outside.txt",
        "/assets/missing.js",
    ] {
        assert_eq!(call(&f, "GET", path, None).status, 404, "{path}");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Guards, in the order of the contract

#[test]
fn a_wrong_host_gets_forbidden_host_before_anything_else() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for host in [
        "evil.example",
        "127.0.0.1",
        "127.0.0.1.evil.example:80",
        "localhost:1",
    ] {
        let reply = call_with(&f, "GET", "/api/workflow", None, &|n, v| {
            if n == "Host" {
                Some(host.to_string())
            } else {
                Some(v)
            }
        });
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (403, "forbidden_host"),
            "{host}"
        );
        // The answer holds nothing about the workflow.
        assert!(!reply.body.contains("hello"));
    }
    // Host comes before the path and the method.
    let reply = call_with(&f, "DELETE", "/nowhere", None, &|n, v| {
        if n == "Host" {
            Some("evil".into())
        } else {
            Some(v)
        }
    });
    assert_eq!(reply.code(), "forbidden_host");
    // A request with no Host at all.
    let reply = raw(f.port, b"GET /api/workflow HTTP/1.1\r\n\r\n");
    assert_eq!(reply.code(), "forbidden_host");
}

#[test]
fn the_checks_run_in_the_order_the_contract_gives() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let no_token = |n: &str, v: String| if n == "Authorization" { None } else { Some(v) };
    // Path before method, method before origin.
    assert_eq!(call(&f, "GET", "/api/nothing", None).code(), "not_found");
    let reply = call(&f, "DELETE", "/api/workflow", None);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (405, "method_not_allowed")
    );
    assert_eq!(reply.header("allow"), Some("GET, PUT"));
    assert_eq!(
        call(&f, "PUT", "/api/run", None).header("allow"),
        Some("POST")
    );
    let foreign = |n: &str, v: String| match n {
        "Origin" => Some("http://evil.example".to_string()),
        "Authorization" => None,
        _ => Some(v),
    };
    // Origin before the token.
    assert_eq!(
        call_with(&f, "PUT", "/api/workflow", Some("{}"), &foreign).code(),
        "forbidden_origin"
    );
    assert_eq!(
        call_with(&f, "GET", "/api/workflow", None, &no_token).code(),
        "unauthorized"
    );
    // Token before content type, content type before size, size before shape.
    let bad_type = |n: &str, v: String| match n {
        "Content-Type" => Some("text/plain".to_string()),
        "Authorization" => None,
        _ => Some(v),
    };
    assert_eq!(
        call_with(&f, "POST", "/api/validate", Some("{}"), &bad_type).code(),
        "unauthorized"
    );
    let bad_type = |n: &str, v: String| {
        if n == "Content-Type" {
            Some("text/plain".to_string())
        } else {
            Some(v)
        }
    };
    assert_eq!(
        call_with(
            &f,
            "POST",
            "/api/validate",
            Some("x".repeat(2 << 20).as_str()),
            &bad_type
        )
        .code(),
        "bad_request"
    );
    assert_eq!(
        call(&f, "POST", "/api/validate", Some(&"x".repeat(2 << 20))).code(),
        "too_large"
    );
    assert_eq!(
        call(&f, "POST", "/api/validate", Some("not json")).code(),
        "bad_request"
    );
    // Shape before name, name before the root, the root before base_hash, base_hash before the text.
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"text\":1,\"base_hash\":null}")
        )
        .code(),
        "bad_request"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"name\":\"Bad_Name\",\"text\":\"x\",\"base_hash\":\"zz\"}")
        )
        .code(),
        "bad_name"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"name\":\"other\",\"text\":\"x\",\"base_hash\":\"zz\"}")
        )
        .code(),
        "read_only_workflow"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"text\":\"x\",\"base_hash\":\"zz\"}")
        )
        .code(),
        "bad_hash"
    );
    let big = "a".repeat(262_145);
    assert_eq!(
        call(&f, "PUT", "/api/workflow", Some(&save_body(&big, None))).code(),
        "too_large"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some(&save_body("not: [valid", None))
        )
        .code(),
        "invalid_workflow"
    );
}

#[test]
fn a_body_over_one_mebibyte_is_refused_with_too_large() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = format!("{{\"text\":\"{}\"}}", "a".repeat(1_048_576));
    let reply = call(&f, "POST", "/api/validate", Some(&body));
    assert_eq!((reply.status, reply.code().as_str()), (413, "too_large"));
    // A body under the limit whose text is over the limit of the text (262,144 bytes) is `too_large` as well.
    assert_eq!(
        call(
            &f,
            "POST",
            "/api/validate",
            Some(&format!("{{\"text\":\"{}\"}}", "a".repeat(262_145)))
        )
        .code(),
        "too_large"
    );
}

/// The answer to a `HEAD` has the headers of the answer to a `GET` and no body: a client that reads a body after it
/// would take the next bytes for a new answer.
#[test]
fn the_answer_to_a_head_request_has_no_body() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let request = format!(
        "HEAD /api/workflow HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        f.port
    );
    let reply = raw(f.port, request.as_bytes());
    assert_eq!(reply.status, 405);
    assert_eq!(reply.header("Allow"), Some("GET, PUT"));
    assert!(reply.header("Content-Length").is_some_and(|n| n != "0"));
    assert_eq!(reply.body, "");
}

/// The limit is 1,048,576 bytes: a body of exactly that size is read and fails as a body that is not JSON, and one byte
/// more is `too_large` before it is read.
#[test]
fn the_body_limit_is_exactly_one_mebibyte() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let at_the_limit = "x".repeat(1_048_576);
    let reply = call(&f, "POST", "/api/validate", Some(&at_the_limit));
    assert_eq!((reply.status, reply.code().as_str()), (400, "bad_request"));
    let over = "x".repeat(1_048_577);
    let reply = call(&f, "POST", "/api/validate", Some(&over));
    assert_eq!((reply.status, reply.code().as_str()), (413, "too_large"));
}

#[test]
fn a_request_line_or_headers_over_their_caps_are_refused() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let long = format!(
        "GET /{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        "a".repeat(9000),
        f.port
    );
    assert_eq!(raw(f.port, long.as_bytes()).code(), "bad_request");
    let many: String = (0..70).map(|i| format!("X-H{i}: v\r\n")).collect();
    let req = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{many}\r\n", f.port);
    assert_eq!(raw(f.port, req.as_bytes()).code(), "bad_request");
    let wide = format!(
        "GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Big: {}\r\n\r\n",
        f.port,
        "a".repeat(40_000)
    );
    assert_eq!(raw(f.port, wide.as_bytes()).code(), "bad_request");
    let chunked = format!("POST /api/session HTTP/1.1\r\nHost: 127.0.0.1:{0}\r\nOrigin: http://127.0.0.1:{0}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n", f.port);
    assert_eq!(raw(f.port, chunked.as_bytes()).code(), "bad_request");
    assert_eq!(raw(f.port, b"nonsense\r\n\r\n").code(), "bad_request");
}

#[test]
fn the_server_listens_on_the_loopback_address_only() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let listing = Command::new("ss").args(["-ltnH"]).output();
    if let Ok(out) = listing {
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let mine: Vec<&str> = text
            .lines()
            .filter(|l| l.contains(&format!(":{}", f.port)))
            .collect();
        assert!(!mine.is_empty(), "{text}");
        assert!(
            mine.iter()
                .all(|l| l.contains(&format!("127.0.0.1:{}", f.port))),
            "{mine:?}"
        );
    }
}

#[test]
fn idle_sockets_cannot_hold_the_connection_cap() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    // As many connections as the cap, each one open and silent.
    let idle: Vec<TcpStream> = (0..workflow_adapters::canvas::MAX_CONNECTIONS)
        .map(|_| TcpStream::connect(("127.0.0.1", f.port)).unwrap())
        .collect();
    // The next one takes the place of the oldest silent one, and is answered.
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    // The oldest silent connection was closed, so it reads the end of the stream and not a timeout.
    let mut oldest = &idle[0];
    oldest
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut byte = [0u8; 1];
    assert!(matches!(oldest.read(&mut byte), Ok(0) | Err(_)));
}

/// Sends the start of a request that is never finished, so the connection has sent a byte and stays open.
fn open_with_a_byte(port: u16) -> TcpStream {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.write_all(b"G").unwrap();
    stream
}

/// Whether the server has closed `stream`: it reads the end of the stream and not a timeout.
fn closed_by_the_server(stream: &TcpStream) -> bool {
    let mut stream = stream;
    stream
        .set_read_timeout(Some(Duration::from_millis(300)))
        .unwrap();
    let mut byte = [0u8; 1];
    matches!(stream.read(&mut byte), Ok(0))
        || matches!(
            stream.read(&mut byte),
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset
        )
}

/// Whether the server has read everything that `client` has sent: on Linux, the receive queue of the server's end of
/// the connection is empty (loopback delivers a write at once, so a queue that is empty means the server read it).
/// `None` where the connection table cannot be read.
fn server_has_read_all(client: &TcpStream, server_port: u16) -> Option<bool> {
    let client_port = client.local_addr().ok()?.port();
    let table = std::fs::read_to_string("/proc/net/tcp").ok()?;
    table.lines().skip(1).find_map(|line| {
        let mut fields = line.split_whitespace();
        let local = fields.nth(1)?;
        let remote = fields.next()?;
        let _state = fields.next()?;
        let queues = fields.next()?;
        let port_of = |address: &str| u16::from_str_radix(address.rsplit(':').next()?, 16).ok();
        if port_of(local)? != server_port || port_of(remote)? != client_port {
            return None;
        }
        let received = u32::from_str_radix(queues.split(':').nth(1)?, 16).ok()?;
        Some(received == 0)
    })
}

/// Waits until the server has read what `client` sent, so that the connection has moved on from reading its head.
/// Where that cannot be seen, it waits half a second, as it did before.
fn wait_until_the_server_has_read(client: &TcpStream, server_port: u16) {
    if server_has_read_all(client, server_port).is_none() {
        std::thread::sleep(Duration::from_millis(500));
        return;
    }
    wait_until("the server to read what was sent", || {
        server_has_read_all(client, server_port) == Some(true)
    });
}

#[test]
fn connections_that_sent_a_byte_cannot_hold_the_connection_cap() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    // As many connections as the cap, each one with a byte sent and nothing more.
    let held: Vec<TcpStream> = (0..workflow_adapters::canvas::MAX_CONNECTIONS)
        .map(|_| open_with_a_byte(f.port))
        .collect();
    let asked = Instant::now();
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(
        asked.elapsed() < Duration::from_secs(2),
        "{:?}",
        asked.elapsed()
    );
    assert!(closed_by_the_server(&held[0]), "the oldest one is closed");
}

#[test]
fn clients_that_never_read_a_large_answer_cannot_hold_the_connection_cap() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    f._page.write("big.bin", &vec![b'x'; 4_000_000]);
    let request = format!(
        "GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        f.port
    );
    // One more client than the cap, each asking for the large file and reading none of it.
    let readers: Vec<TcpStream> = (0..=workflow_adapters::canvas::MAX_CONNECTIONS)
        .map(|_| {
            let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            stream
        })
        .collect();
    let asked = Instant::now();
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(
        asked.elapsed() < Duration::from_secs(2),
        "{:?}",
        asked.elapsed()
    );
    drop(readers);
}

/// A request whose body has only begun to arrive: the head is complete and `first` bytes of the body are sent.
fn begin_upload(f: &Fixture, body: &str, first: usize) -> TcpStream {
    let head = format!(
        "POST /api/validate HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {length}\r\n\r\n",
        port = f.port,
        token = f.token.as_deref().unwrap(),
        length = body.len()
    );
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(&body.as_bytes()[..first]).unwrap();
    stream
}

/// Sends the rest of the body and reads the answer to the end.
fn finish_upload(mut stream: TcpStream, body: &str, first: usize) -> Option<u16> {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream.write_all(&body.as_bytes()[first..]).ok()?;
    let mut bytes = Vec::new();
    let _ = stream.read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes)
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok())
}

fn validate_body() -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(HELLO));
    body.compact()
}

/// A request that is half sent is not closed to make room, however many connections come after it: a client that sends
/// a large save slowly would otherwise never finish it.
#[test]
fn a_slow_honest_upload_survives_a_churn_of_one_byte_sockets() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = validate_body();
    let first = body.len() / 2;
    let upload = begin_upload(&f, &body, first);
    // The upload is the oldest connection that has not passed the token check, so it is the one that would be closed
    // first if the churn came before the server had read its head. Wait until it has.
    wait_until_the_server_has_read(&upload, f.port);
    // Many more connections than the cap, each one with a byte sent, so each one is closed for the next.
    let churn: Vec<TcpStream> = (0..120).map(|_| open_with_a_byte(f.port)).collect();
    // The server takes the connections one after another. Each one beyond the cap closes the oldest, so all but the last 31 are
    // closed when it has taken all 120 (the upload and 31 of them fit). Wait for the last of them, which is what the old pause
    // stood for.
    wait_until("the server to take all the connections", || {
        closed_by_the_server(&churn[120 - (workflow_adapters::canvas::MAX_CONNECTIONS - 1) - 1])
    });
    assert_eq!(finish_upload(upload, &body, first), Some(200));
    drop(churn);
}

/// A connection that is still reading its head is closed before one that is reading its body, and the oldest of them
/// first.
#[test]
fn a_full_server_closes_a_head_before_a_body() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = validate_body();
    let first = body.len() / 2;
    // The upload is the oldest connection, and 31 connections with a byte sent come after it: the table is full.
    let upload = begin_upload(&f, &body, first);
    let heads: Vec<TcpStream> = (0..31).map(|_| open_with_a_byte(f.port)).collect();
    std::thread::sleep(Duration::from_millis(100));
    let newcomer = open_with_a_byte(f.port);
    std::thread::sleep(Duration::from_millis(200));
    assert!(closed_by_the_server(&heads[0]), "the oldest head is closed");
    assert!(!closed_by_the_server(&heads[1]), "and only that one");
    assert_eq!(finish_upload(upload, &body, first), Some(200));
    drop((heads, newcomer));
}

/// A request to `POST /api/session` that has sent its head and a part of its body: the body is read before there is any
/// token to check, so a stranger can hold a connection this way for as long as the body deadline lets it.
fn stalled_session(port: u16) -> TcpStream {
    let head = format!(
        "POST /api/session HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{{\"code\"",
    );
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.write_all(head.as_bytes()).unwrap();
    stream
}

/// A `GET /api/workflow` whose head arrives in two pieces, a little apart, as from a slow network: for that long the
/// connection is new and has no token checked. Answers the status.
fn get_workflow_with_a_slow_head(f: &Fixture) -> u16 {
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let first = format!(
        "GET /api/workflow HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n",
        f.port
    );
    let rest = format!(
        "Authorization: Bearer {}\r\n\r\n",
        f.token.as_deref().unwrap()
    );
    let _ = stream.write_all(first.as_bytes());
    std::thread::sleep(Duration::from_millis(40));
    let _ = stream.write_all(rest.as_bytes());
    let mut bytes = Vec::new();
    let _ = stream.read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes)
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok())
        .unwrap_or(0)
}

/// Sockets that stall a session body, arriving all the time, do not keep an honest call from being answered: the call
/// that has just arrived is not the one that makes room, because older connections that have passed no token check
/// are closed first. An attacker that opens one every 10 ms lands in the head of an honest call every time, so a rule
/// that closes the newest connection when the others are stalled bodies loses calls here.
#[test]
fn an_honest_call_is_answered_while_sockets_with_a_stalled_session_body_keep_arriving() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let stop = AtomicBool::new(false);
    /// Stops the attacker when the test ends, however it ends, so that a failed assertion does not wait for it.
    struct StopOnDrop<'a>(&'a AtomicBool);
    impl Drop for StopOnDrop<'_> {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    std::thread::scope(|scope| {
        let _stopper = StopOnDrop(&stop);
        let attacker = scope.spawn(|| {
            let mut held: Vec<TcpStream> = (0..31).map(|_| stalled_session(f.port)).collect();
            while !stop.load(Ordering::SeqCst) {
                held.push(stalled_session(f.port));
                std::thread::sleep(Duration::from_millis(10));
            }
            held.len()
        });
        std::thread::sleep(Duration::from_millis(200));
        for round in 0..50 {
            assert_eq!(get_workflow_with_a_slow_head(&f), 200, "call {round}");
        }
        stop.store(true, Ordering::SeqCst);
        // About a hundred a second came in while the calls were made.
        assert!(attacker.join().unwrap() > 100);
    });
}

/// An honest upload with a token is not cut by stalled session bodies that keep arriving and fill the table over and
/// over for as long as the upload lasts, since only the ones with no token are closed to make room.
#[test]
fn a_slow_honest_upload_survives_a_churn_of_stalled_session_bodies_too() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = validate_body();
    let first = body.len() / 2;
    let upload = begin_upload(&f, &body, first);
    let mut churn: Vec<TcpStream> = Vec::new();
    for _ in 0..80 {
        churn.push(stalled_session(f.port));
        std::thread::sleep(Duration::from_millis(25));
    }
    assert_eq!(finish_upload(upload, &body, first), Some(200));
    drop(churn);
}

/// A request that is at work is not closed to make room, however many connections come after it, and its answer
/// arrives.
#[test]
fn a_request_at_work_is_not_cut_when_more_connections_arrive_and_still_gets_its_answer() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    std::thread::scope(|scope| {
        let working = scope.spawn(|| call(&f, "POST", "/api/run", Some(run_body())));
        // The start is inside the entry now, and the request is at work.
        wait_until("the request to be at work", || {
            f.entry.entered.load(Ordering::SeqCst) == 1
        });
        let churn: Vec<TcpStream> = (0..40).map(|_| open_with_a_byte(f.port)).collect();
        std::thread::sleep(Duration::from_millis(300));
        release.send(()).unwrap();
        let reply = working.join().unwrap();
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "trust_required"),
            "{}",
            reply.body
        );
        drop(churn);
    });
}

/// With every connection at work, there is nothing to close, and the next connection is refused at once.
#[test]
fn when_every_connection_is_at_work_the_next_one_is_closed() {
    use workflow_adapters::canvas::MAX_CONNECTIONS;
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    // One request at a time. A connection that has not yet passed the token check can be closed to make room, and on a
    // loaded machine a slow thread would lose its place, so each request is sent when the one before it has been read
    // by the server. The first one is inside the entry, which waits at the gate. The others wait for the lock that
    // a start holds, and nothing outside the server shows that they have reached it: after the last one has been
    // read they get a fixed settling pause for that. The assertion below needs the 32 to be past the token check, so
    // the pause is a time the test depends on, and a longer one only makes it safer.
    let request = run_request(&f);
    let mut workers = Vec::new();
    for _ in 0..MAX_CONNECTIONS {
        let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        wait_until_the_server_has_read(&stream, f.port);
        workers.push(stream);
    }
    wait_until("the first request to be at work", || {
        f.entry.entered.load(Ordering::SeqCst) >= 1
    });
    std::thread::sleep(Duration::from_millis(500));
    let request = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", f.port);
    let refused = raw(f.port, request.as_bytes());
    assert_eq!(refused.status, 0, "the 33rd connection gets no answer");
    for _ in 0..MAX_CONNECTIONS {
        release.send(()).unwrap();
    }
    for worker in workers {
        assert_eq!(finish_upload(worker, "", 0), Some(409));
    }
    // With the work done there is room again.
    assert_eq!(call(&f, "GET", "/", None).status, 200);
}

/// A connection that has been answered and is only being drained is not at work: it goes back to being one that can be
/// closed. Thirty-two clients that send a request with a wrong token and a large body, and then read nothing, are
/// answered at once and drained for up to five seconds; they must not keep the next connection out for that time.
#[test]
fn connections_that_are_only_being_drained_do_not_keep_the_next_one_out() {
    use workflow_adapters::canvas::MAX_CONNECTIONS;
    let _serial = one_at_a_time();
    let f = fixture(None);
    let request = format!(
        "PUT /api/workflow HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nAuthorization: Bearer wrong\r\nContent-Length: 5000000\r\n\r\n",
        port = f.port
    );
    let drained: Vec<TcpStream> = (0..MAX_CONNECTIONS)
        .map(|_| {
            let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            stream.write_all(&vec![b'x'; 100_000]).unwrap();
            stream
        })
        .collect();
    // Each was answered with 401 before its body was read, and the server now reads and drops what it sends.
    std::thread::sleep(Duration::from_millis(500));
    let asked = Instant::now();
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(
        asked.elapsed() < Duration::from_secs(2),
        "{:?}",
        asked.elapsed()
    );
    drop(drained);
}

/// A connection that sends nothing is given up on at the first-byte time, with no other connection to make room.
#[test]
fn a_connection_that_sends_nothing_is_closed_at_the_first_byte_time() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let started = Instant::now();
    let mut byte = [0u8; 1];
    assert!(matches!((&stream).read(&mut byte), Ok(0)));
    assert!(
        started.elapsed() < Duration::from_millis(2600),
        "{:?}",
        started.elapsed()
    );
}

/// A head that is begun and not finished is given up on at the head time, which is later than the first-byte time.
#[test]
fn a_head_that_stops_is_closed_at_the_head_time() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream.write_all(b"GET / HT").unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(8)))
        .unwrap();
    let started = Instant::now();
    let mut byte = [0u8; 1];
    assert!(matches!(stream.read(&mut byte), Ok(0)));
    let took = started.elapsed();
    assert!(
        took > Duration::from_secs(3) && took < Duration::from_secs(6),
        "{took:?}"
    );
}

/// The cap is 32: the 32nd silent connection is kept, and the 33rd closes the first. The timeouts are the numbers the
/// documents give.
#[test]
fn the_connection_cap_is_thirty_two_and_the_thirty_third_closes_the_first() {
    use workflow_adapters::canvas::{
        DRAIN_TIMEOUT, FIRST_BYTE_TIMEOUT, HEAD_TIMEOUT, MAX_CONNECTIONS, REQUEST_TIMEOUT,
        WRITE_CHUNK_BYTES, WRITE_TIMEOUT, YOUNG_GRACE,
    };
    assert_eq!(MAX_CONNECTIONS, 32);
    assert_eq!(DRAIN_TIMEOUT, Duration::from_secs(5));
    assert_eq!(WRITE_CHUNK_BYTES, 64 * 1024);
    assert_eq!(YOUNG_GRACE, Duration::from_secs(1));
    assert_eq!(FIRST_BYTE_TIMEOUT, Duration::from_secs(2));
    assert_eq!(HEAD_TIMEOUT, Duration::from_secs(5));
    assert_eq!(REQUEST_TIMEOUT, Duration::from_secs(15));
    assert_eq!(WRITE_TIMEOUT, Duration::from_secs(15));
    let _serial = one_at_a_time();
    let f = fixture(None);
    // Silent connections are closed after two seconds, so the whole test stays well inside that.
    let mut held: Vec<TcpStream> = (0..32)
        .map(|_| TcpStream::connect(("127.0.0.1", f.port)).unwrap())
        .collect();
    std::thread::sleep(Duration::from_millis(200));
    assert!(!closed_by_the_server(&held[0]), "32 connections fit");
    held.push(TcpStream::connect(("127.0.0.1", f.port)).unwrap());
    std::thread::sleep(Duration::from_millis(200));
    assert!(closed_by_the_server(&held[0]), "the 33rd closes the first");
    assert!(!closed_by_the_server(&held[1]), "and only the first");
}
