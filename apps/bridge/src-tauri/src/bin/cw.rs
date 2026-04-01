//! cw — transparent PTY proxy for Claude/Codex with Bridge remote input.

use nix::sys::termios::{self, SetArg};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::env;
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::path::PathBuf;
use std::process;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use futures_util::StreamExt;
use tokio::sync::mpsc;

static LOG_FILE: once_cell::sync::Lazy<Mutex<Option<std::fs::File>>> =
    once_cell::sync::Lazy::new(|| Mutex::new(None));

macro_rules! cw_log {
    ($($arg:tt)*) => {
        if let Ok(mut guard) = LOG_FILE.lock() {
            if let Some(ref mut f) = *guard {
                let _ = writeln!(f, "{}", format_args!($($arg)*));
            }
        }
    };
}

fn init_log_file(session_id: &uuid::Uuid) {
    let dir = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("/tmp"))
        .join(".cw/logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join(format!("{}.log", session_id));
    if let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        if let Ok(mut guard) = LOG_FILE.lock() {
            *guard = Some(f);
        }
    }
}

fn get_pty_size() -> PtySize {
    match terminal_size::terminal_size() {
        Some((terminal_size::Width(w), terminal_size::Height(h))) => PtySize {
            rows: h,
            cols: w,
            pixel_width: 0,
            pixel_height: 0,
        },
        None => PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        },
    }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();

    let mut bridge_addr: Option<String> = env::var("CW_BRIDGE").ok();
    let mut agent_args: Vec<String> = vec![];
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--bridge" && i + 1 < args.len() {
            bridge_addr = Some(args[i + 1].clone());
            i += 2;
        } else {
            agent_args.push(args[i].clone());
            i += 1;
        }
    }

    if agent_args.is_empty() {
        eprintln!("Usage: cw [--bridge HOST:PORT] <claude|codex|gemini> [args...]");
        process::exit(1);
    }

    let agent = agent_args[0].clone();
    if agent != "claude" && agent != "codex" && agent != "gemini" {
        eprintln!(
            "cw: unsupported agent '{}'. Use 'claude', 'codex', or 'gemini'.",
            agent
        );
        process::exit(1);
    }

    let cli_args: Vec<String> = agent_args[1..].to_vec();
    let session_id = uuid::Uuid::new_v4();
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    init_log_file(&session_id);
    cw_log!(
        "[cw] session={} agent={} cwd={}",
        session_id,
        agent,
        cwd.display()
    );
    if let Some(ref addr) = bridge_addr {
        cw_log!("[cw] bridge={}", addr);
    }

    let stdin_fd = std::io::stdin().as_raw_fd();
    let saved_termios = {
        let fd = unsafe { std::os::fd::BorrowedFd::borrow_raw(stdin_fd) };
        termios::tcgetattr(fd).ok()
    };

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(get_pty_size())
        .expect("cw: failed to create pty");

    let mut cmd = CommandBuilder::new(&agent);
    for arg in &cli_args {
        cmd.arg(arg);
    }
    cmd.cwd(&cwd);
    cmd.env(
        "TERM",
        env::var("TERM").unwrap_or_else(|_| "xterm-256color".into()),
    );

    let child = pair.slave.spawn_command(cmd).expect("cw: spawn failed");
    drop(pair.slave);

    let reader = pair
        .master
        .try_clone_reader()
        .expect("cw: clone reader failed");
    let writer = pair
        .master
        .take_writer()
        .expect("cw: take writer failed");

    if let Some(ref tc) = saved_termios {
        let mut raw = tc.clone();
        termios::cfmakeraw(&mut raw);
        let fd = unsafe { std::os::fd::BorrowedFd::borrow_raw(stdin_fd) };
        termios::tcsetattr(fd, SetArg::TCSANOW, &raw).ok();
    }

    let exit_code = run_relay(
        pair.master,
        reader,
        writer,
        child,
        &session_id,
        &agent,
        &cwd,
        bridge_addr.as_deref(),
    );

    if let Some(ref tc) = saved_termios {
        let fd = unsafe { std::os::fd::BorrowedFd::borrow_raw(stdin_fd) };
        termios::tcsetattr(fd, SetArg::TCSANOW, tc).ok();
    }

    process::exit(exit_code);
}

fn run_relay(
    master: Box<dyn portable_pty::MasterPty + Send>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    mut child: Box<dyn portable_pty::Child + Send>,
    session_id: &uuid::Uuid,
    agent: &str,
    cwd: &PathBuf,
    bridge_addr: Option<&str>,
) -> i32 {
    let socket_path = format!("/tmp/cw-{}.sock", session_id);

    let child_pid = child.process_id().unwrap_or(0);
    let child_alive = Arc::new(AtomicBool::new(true));
    let pty_writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(writer));

    let (pty_out_tx, mut pty_out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 32768];
        let mut reader = reader;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if pty_out_tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    });

    let writer_for_stdin = Arc::clone(&pty_writer);
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let stdin = std::io::stdin();
        let mut stdin = stdin.lock();
        loop {
            match stdin.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if let Ok(mut w) = writer_for_stdin.lock() {
                        if w.write_all(&buf[..n]).is_err() {
                            break;
                        }
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    });

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("cw: failed to create tokio runtime");

    rt.block_on(async {
        let mut socket_listener = {
            let _ = std::fs::remove_file(&socket_path);
            tokio::net::UnixListener::bind(&socket_path).expect("cw: failed to bind unix socket")
        };
        let mut socket_check_tick = tokio::time::interval(std::time::Duration::from_secs(5));

        let (tap_tx, tap_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let tap_fwd = tap_tx.clone();
        let bridge_state =
            BridgeConnection::start(bridge_addr, session_id, agent, cwd, &socket_path, tap_rx)
                .await;

        let mut sigwinch =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::window_change())
                .expect("cw: failed to register SIGWINCH handler");

        let mut child_check_tick = tokio::time::interval(std::time::Duration::from_millis(200));
        let mut exit_code = 0i32;
        let mut child_exited = false;

        loop {
            tokio::select! {
                biased;

                chunk = pty_out_rx.recv() => {
                    match chunk {
                        Some(data) => {
                            let _ = std::io::stdout().write_all(&data);
                            let _ = std::io::stdout().flush();
                            let _ = tap_fwd.send(data);
                        }
                        None => break,
                    }
                }

                _ = sigwinch.recv() => {
                    let _ = master.resize(get_pty_size());
                }

                _ = child_check_tick.tick(), if !child_exited => {
                    if let Ok(Some(status)) = child.try_wait() {
                        exit_code = status.exit_code() as i32;
                        child_exited = true;
                        child_alive.store(false, Ordering::SeqCst);
                    }
                }

                result = socket_listener.accept() => {
                    if let Ok((stream, _)) = result {
                        let w = Arc::clone(&pty_writer);
                        let alive = Arc::clone(&child_alive);
                        let pid = child_pid;
                        tokio::spawn(async move {
                            handle_socket_client_pty(stream, w, alive, pid).await;
                        });
                    }
                }

                _ = socket_check_tick.tick() => {
                    if !std::path::Path::new(&socket_path).exists() {
                        cw_log!("[cw] socket file vanished, rebinding {}", socket_path);
                        drop(socket_listener);
                        let _ = std::fs::remove_file(&socket_path);
                        socket_listener = match tokio::net::UnixListener::bind(&socket_path) {
                            Ok(l) => {
                                cw_log!("[cw] socket rebound OK");
                                l
                            }
                            Err(e) => {
                                cw_log!("[cw] socket rebind failed: {}", e);
                                break;
                            }
                        };
                    }
                }
            }
        }

        if !child_exited {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            if let Ok(Some(status)) = child.try_wait() {
                exit_code = status.exit_code() as i32;
            }
            child_alive.store(false, Ordering::SeqCst);
        }

        let _ = std::io::stdout().flush();
        bridge_state.shutdown().await;
        let _ = std::fs::remove_file(&socket_path);

        exit_code
    })
}

async fn handle_socket_client_pty(
    stream: tokio::net::UnixStream,
    pty_writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child_alive: Arc<AtomicBool>,
    child_pid: u32,
) {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let (reader, mut writer) = stream.into_split();
    let mut lines = BufReader::new(reader).lines();

    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&line) else {
            let _ = writer
                .write_all(b"{\"ok\":false,\"error\":\"invalid json\"}\n")
                .await;
            continue;
        };

        let msg_type = parsed
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        match msg_type {
            "input" => {
                let text = parsed
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let result = pty_writer.lock().unwrap().write_all(text.as_bytes());
                match result {
                    Ok(_) => {
                        let _ = writer.write_all(b"{\"ok\":true}\n").await;
                    }
                    Err(e) => {
                        let resp = format!("{{\"ok\":false,\"error\":\"{}\"}}\n", e);
                        let _ = writer.write_all(resp.as_bytes()).await;
                    }
                }
            }
            "status" => {
                let alive = child_alive.load(Ordering::SeqCst);
                let resp =
                    format!("{{\"ok\":true,\"alive\":{},\"pid\":{}}}\n", alive, child_pid);
                let _ = writer.write_all(resp.as_bytes()).await;
            }
            _ => {
                let _ = writer
                    .write_all(b"{\"ok\":false,\"error\":\"unknown type\"}\n")
                    .await;
            }
        }
    }
}

// --- Bridge connection management ---

struct BridgeConnection {
    shutdown_tx: Option<tokio::sync::watch::Sender<bool>>,
}

fn frame_pty_chunk(
    chunk: Vec<u8>,
) -> Result<bytes::Bytes, std::convert::Infallible> {
    let mut v = Vec::with_capacity(4 + chunk.len());
    v.extend_from_slice(&(chunk.len() as u32).to_be_bytes());
    v.extend_from_slice(&chunk);
    Ok(bytes::Bytes::from(v))
}

impl BridgeConnection {
    async fn start(
        bridge_addr: Option<&str>,
        session_id: &uuid::Uuid,
        agent: &str,
        cwd: &PathBuf,
        socket_path: &str,
        tap_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    ) -> Self {
        let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);

        if let Some(addr) = bridge_addr {
            let addr = addr.to_string();
            let sid = session_id.to_string();
            let agent = agent.to_string();
            let cwd_str = cwd.display().to_string();
            let sock = socket_path.to_string();
            tokio::spawn(bridge_loop(
                addr,
                sid,
                agent,
                cwd_str,
                sock,
                shutdown_rx,
                tap_rx,
            ));
        } else {
            let sid = session_id.to_string();
            let agent = agent.to_string();
            let cwd_str = cwd.display().to_string();
            let sock = socket_path.to_string();
            tokio::spawn(bridge_discover_loop(
                sid,
                agent,
                cwd_str,
                sock,
                shutdown_rx,
                tap_rx,
            ));
        }

        Self {
            shutdown_tx: Some(shutdown_tx),
        }
    }

    async fn shutdown(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
    }
}

async fn discover_bridge() -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(1))
        .build()
        .ok()?;

    for port in 7860..=7869 {
        let url = format!("http://127.0.0.1:{}/status", port);
        if let Ok(resp) = client.get(&url).send().await {
            if let Ok(body) = resp.json::<serde_json::Value>().await {
                if body.get("bridgeId").is_some() {
                    return Some(format!("127.0.0.1:{}", port));
                }
            }
        }
    }
    None
}

async fn bridge_discover_loop(
    session_id: String,
    agent: String,
    cwd: String,
    socket_path: String,
    mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
    mut tap_rx: mpsc::UnboundedReceiver<Vec<u8>>,
) {
    'outer: loop {
        if *shutdown_rx.borrow() {
            return;
        }

        let addr = loop {
            tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(3)) => {}
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        return;
                    }
                    continue;
                }
            }
            if let Some(a) = discover_bridge().await {
                break a;
            }
        };

        if *shutdown_rx.borrow() {
            return;
        }

        match bridge_register(&addr, &session_id, &agent, &cwd, &socket_path).await {
            Ok(_) => cw_log!("[cw] registered with bridge at {}", addr),
            Err(e) => {
                cw_log!("[cw] register failed: {}", e);
                continue 'outer;
            }
        }

        let (body_tx, body_rx) = mpsc::channel::<Vec<u8>>(64);
        let stream = tokio_stream::wrappers::ReceiverStream::new(body_rx).map(frame_pty_chunk);
        let pty_url = format!("http://{}/cw/pty/{}", addr, session_id);
        let uploader = tokio::spawn(async move {
            let _ = http_client()
                .post(&pty_url)
                .header("Content-Type", "application/octet-stream")
                .body(reqwest::Body::wrap_stream(stream))
                .send()
                .await;
        });

        let mut hb = tokio::time::interval(std::time::Duration::from_secs(10));
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        let _ = bridge_unregister(&addr, &session_id).await;
                        drop(body_tx);
                        let _ = uploader.await;
                        return;
                    }
                }
                _ = hb.tick() => {
                    if bridge_heartbeat(&addr, &session_id).await.is_err() {
                        cw_log!("[cw] heartbeat failed, will re-discover");
                        break;
                    }
                }
                v = tap_rx.recv() => {
                    match v {
                        Some(chunk) => {
                            if body_tx.send(chunk).await.is_err() {
                                break;
                            }
                        }
                        None => {
                            let _ = bridge_unregister(&addr, &session_id).await;
                            drop(body_tx);
                            let _ = uploader.await;
                            return;
                        }
                    }
                }
            }
        }
        let _ = bridge_unregister(&addr, &session_id).await;
        drop(body_tx);
        let _ = uploader.await;
        continue 'outer;
    }
}

async fn bridge_loop(
    addr: String,
    session_id: String,
    agent: String,
    cwd: String,
    socket_path: String,
    mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
    mut tap_rx: mpsc::UnboundedReceiver<Vec<u8>>,
) {
    match bridge_register(&addr, &session_id, &agent, &cwd, &socket_path).await {
        Ok(_) => cw_log!("[cw] registered with bridge at {}", addr),
        Err(e) => cw_log!("[cw] register failed: {}", e),
    }

    let (body_tx, body_rx) = mpsc::channel::<Vec<u8>>(64);
    let stream = tokio_stream::wrappers::ReceiverStream::new(body_rx).map(frame_pty_chunk);
    let pty_url = format!("http://{}/cw/pty/{}", addr, session_id);
    let uploader = tokio::spawn(async move {
        let _ = http_client()
            .post(&pty_url)
            .header("Content-Type", "application/octet-stream")
            .body(reqwest::Body::wrap_stream(stream))
            .send()
            .await;
    });

    let mut hb = tokio::time::interval(std::time::Duration::from_secs(10));
    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    let _ = bridge_unregister(&addr, &session_id).await;
                    drop(body_tx);
                    let _ = uploader.await;
                    return;
                }
            }
            _ = hb.tick() => {
                if let Err(e) = bridge_heartbeat(&addr, &session_id).await {
                    cw_log!("[cw] heartbeat failed: {}, retrying register", e);
                    let _ = bridge_register(&addr, &session_id, &agent, &cwd, &socket_path).await;
                }
            }
            v = tap_rx.recv() => {
                match v {
                    Some(chunk) => {
                        if body_tx.send(chunk).await.is_err() {
                            break;
                        }
                    }
                    None => {
                        let _ = bridge_unregister(&addr, &session_id).await;
                        drop(body_tx);
                        let _ = uploader.await;
                        return;
                    }
                }
            }
        }
    }
    let _ = bridge_unregister(&addr, &session_id).await;
    drop(body_tx);
    let _ = uploader.await;
}

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap_or_default()
}

async fn bridge_register(
    addr: &str,
    session_id: &str,
    agent: &str,
    cwd: &str,
    socket_path: &str,
) -> Result<(), String> {
    let url = format!("http://{}/cw/register", addr);
    let body = serde_json::json!({
        "sessionId": session_id,
        "pid": std::process::id(),
        "agent": agent,
        "cwd": cwd,
        "socketPath": socket_path,
    });
    let resp = http_client()
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("request failed: {}", e))?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(format!("HTTP {}", resp.status()))
    }
}

async fn bridge_heartbeat(addr: &str, session_id: &str) -> Result<(), String> {
    let url = format!("http://{}/cw/heartbeat", addr);
    let body = serde_json::json!({ "sessionId": session_id });
    let resp = http_client()
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("request failed: {}", e))?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(format!("HTTP {}", resp.status()))
    }
}

async fn bridge_unregister(addr: &str, session_id: &str) -> Result<(), String> {
    let url = format!("http://{}/cw/unregister", addr);
    let body = serde_json::json!({ "sessionId": session_id });
    let _ = http_client().post(&url).json(&body).send().await;
    Ok(())
}
