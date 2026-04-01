//! cw — transparent PTY proxy for Claude/Codex with Bridge remote input.

use nix::errno::Errno;
use nix::libc;
use nix::pty::{openpty, OpenptyResult, Winsize};
use nix::sys::signal::{self, SigHandler, Signal};
use nix::sys::termios::{self, SetArg};
use nix::sys::wait::{waitpid, WaitPidFlag, WaitStatus};
use nix::unistd::{close, dup2, execvp, fork, read, setsid, write, ForkResult, Pid};
use std::env;
use std::ffi::CString;
use std::io::Write;
use std::os::fd::{AsRawFd, BorrowedFd, RawFd};
use std::path::PathBuf;
use std::process;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::Mutex;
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

static SIGWINCH_RECEIVED: AtomicBool = AtomicBool::new(false);
static CHILD_PID: AtomicI32 = AtomicI32::new(-1);
static CHILD_EXITED: AtomicBool = AtomicBool::new(false);
static CHILD_EXIT_CODE: AtomicI32 = AtomicI32::new(0);

extern "C" fn handle_sigwinch(_: libc::c_int) {
    SIGWINCH_RECEIVED.store(true, Ordering::SeqCst);
}

extern "C" fn handle_sigchld(_: libc::c_int) {
    let pid = CHILD_PID.load(Ordering::SeqCst);
    if pid > 0 {
        match waitpid(Pid::from_raw(pid), Some(WaitPidFlag::WNOHANG)) {
            Ok(WaitStatus::Exited(_, code)) => {
                CHILD_EXIT_CODE.store(code, Ordering::SeqCst);
                CHILD_EXITED.store(true, Ordering::SeqCst);
            }
            Ok(WaitStatus::Signaled(_, sig, _)) => {
                CHILD_EXIT_CODE.store(128 + sig as i32, Ordering::SeqCst);
                CHILD_EXITED.store(true, Ordering::SeqCst);
            }
            _ => {}
        }
    }
}

fn get_terminal_size() -> Winsize {
    let mut ws = Winsize {
        ws_row: 24,
        ws_col: 80,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    unsafe {
        libc::ioctl(libc::STDIN_FILENO, libc::TIOCGWINSZ, &mut ws);
    }
    ws
}

fn set_pty_size(master_fd: RawFd, ws: &Winsize) {
    unsafe {
        libc::ioctl(master_fd, libc::TIOCSWINSZ, ws as *const Winsize);
    }
}

unsafe fn borrow_fd(raw: RawFd) -> BorrowedFd<'static> {
    BorrowedFd::borrow_raw(raw)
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

    let stdin_fd = unsafe { borrow_fd(libc::STDIN_FILENO) };
    let saved_termios = termios::tcgetattr(stdin_fd).ok();

    let ws = get_terminal_size();
    let OpenptyResult { master, slave } =
        openpty(Some(&ws), None).expect("cw: failed to create pty");
    let master_fd = master.as_raw_fd();

    match unsafe { fork() }.expect("cw: fork failed") {
        ForkResult::Child => {
            drop(master);
            setsid().ok();

            unsafe {
                libc::ioctl(slave.as_raw_fd(), libc::TIOCSCTTY as _, 0);
            }

            dup2(slave.as_raw_fd(), 0).ok();
            dup2(slave.as_raw_fd(), 1).ok();
            dup2(slave.as_raw_fd(), 2).ok();
            if slave.as_raw_fd() > 2 {
                close(slave.as_raw_fd()).ok();
            }

            env::set_var(
                "TERM",
                env::var("TERM").unwrap_or_else(|_| "xterm-256color".into()),
            );

            let bin = CString::new(agent.as_str()).unwrap();
            let mut c_args: Vec<CString> = vec![bin.clone()];
            for a in &cli_args {
                c_args.push(CString::new(a.as_str()).unwrap());
            }
            execvp(&bin, &c_args).expect("cw: exec failed");
            unreachable!();
        }
        ForkResult::Parent { child } => {
            drop(slave);
            CHILD_PID.store(child.as_raw(), Ordering::SeqCst);

            unsafe {
                signal::signal(Signal::SIGWINCH, SigHandler::Handler(handle_sigwinch)).ok();
                signal::signal(Signal::SIGCHLD, SigHandler::Handler(handle_sigchld)).ok();
            }

            if let Some(ref tc) = saved_termios {
                let mut raw = tc.clone();
                termios::cfmakeraw(&mut raw);
                let stdin_fd = unsafe { borrow_fd(libc::STDIN_FILENO) };
                termios::tcsetattr(stdin_fd, SetArg::TCSANOW, &raw).ok();
            }

            let exit_code =
                run_relay(master_fd, &session_id, &agent, &cwd, bridge_addr.as_deref());

            if let Some(ref tc) = saved_termios {
                let stdin_fd = unsafe { borrow_fd(libc::STDIN_FILENO) };
                termios::tcsetattr(stdin_fd, SetArg::TCSANOW, tc).ok();
            }

            process::exit(exit_code);
        }
    }
}

fn set_fd_nonblocking(fd: RawFd) {
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        if flags >= 0 {
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
    }
}

/// Write as much of `pending` to stdout as possible without blocking; leaves the
/// rest on `EAGAIN` so the relay loop can keep draining stdin → PTY.
fn flush_stdout_nonblock(stdout_fd: RawFd, pending: &mut Vec<u8>) {
    if pending.is_empty() {
        return;
    }
    let out = unsafe { borrow_fd(stdout_fd) };
    let mut offset = 0usize;
    while offset < pending.len() {
        match write(out, &pending[offset..]) {
            Ok(0) => break,
            Ok(w) => offset += w,
            Err(Errno::EINTR) => continue,
            Err(Errno::EAGAIN) => break,
            Err(_) => {
                pending.clear();
                return;
            }
        }
    }
    if offset > 0 {
        pending.drain(..offset);
    }
}

async fn drain_stdout_pending(
    stdout_async: &tokio::io::unix::AsyncFd<RawFd>,
    stdout_fd: RawFd,
    pending: &mut Vec<u8>,
    budget: std::time::Duration,
) {
    let deadline = tokio::time::Instant::now() + budget;
    while !pending.is_empty() && tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(
            std::time::Duration::from_millis(50),
            stdout_async.writable(),
        )
        .await
        {
            Ok(Ok(mut guard)) => {
                flush_stdout_nonblock(stdout_fd, pending);
                if !pending.is_empty() {
                    guard.clear_ready();
                }
            }
            _ => break,
        }
    }
}

fn run_relay(
    master_fd: RawFd,
    session_id: &uuid::Uuid,
    agent: &str,
    cwd: &PathBuf,
    bridge_addr: Option<&str>,
) -> i32 {
    let socket_path = format!("/tmp/cw-{}.sock", session_id);

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("cw: failed to create tokio runtime");

    rt.block_on(async {
        set_fd_nonblocking(master_fd);
        let master_fd_async =
            tokio::io::unix::AsyncFd::new(master_fd).expect("cw: AsyncFd failed");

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

        let stdin_raw = libc::STDIN_FILENO;
        set_fd_nonblocking(stdin_raw);
        let stdin_async =
            tokio::io::unix::AsyncFd::new(stdin_raw).expect("cw: AsyncFd stdin failed");

        let stdout_fd = libc::STDOUT_FILENO;
        set_fd_nonblocking(stdout_fd);
        let stdout_async =
            tokio::io::unix::AsyncFd::new(stdout_fd).expect("cw: AsyncFd stdout failed");
        let mut stdout_pending: Vec<u8> = Vec::new();
        let mut buf_master = [0u8; 32768];
        let mut buf_stdin = [0u8; 4096];

        loop {
            if CHILD_EXITED.load(Ordering::SeqCst) {
                drain_master(
                    &master_fd_async,
                    &stdout_async,
                    stdout_fd,
                    &mut stdout_pending,
                    &mut buf_master,
                )
                .await;
                break;
            }

            if SIGWINCH_RECEIVED.swap(false, Ordering::SeqCst) {
                let ws = get_terminal_size();
                set_pty_size(master_fd, &ws);
            }

            tokio::select! {
                biased;
                ready = stdout_async.writable(), if !stdout_pending.is_empty() => {
                    if let Ok(mut guard) = ready {
                        flush_stdout_nonblock(stdout_fd, &mut stdout_pending);
                        if !stdout_pending.is_empty() {
                            guard.clear_ready();
                        }
                    }
                }
                ready = master_fd_async.readable() => {
                    if let Ok(mut guard) = ready {
                        let mut eof = false;
                        loop {
                            match read(master_fd, &mut buf_master) {
                                Ok(0) => {
                                    eof = true;
                                    break;
                                }
                                Ok(n) => {
                                    let _ = tap_fwd.send(buf_master[..n].to_vec());
                                    stdout_pending.extend_from_slice(&buf_master[..n]);
                                    flush_stdout_nonblock(stdout_fd, &mut stdout_pending);
                                }
                                Err(Errno::EAGAIN) => break,
                                Err(Errno::EIO) => break,
                                Err(_) => {
                                    eof = true;
                                    break;
                                }
                            }
                        }
                        guard.clear_ready();
                        if eof {
                            break;
                        }
                    }
                }
                ready = stdin_async.readable() => {
                    if let Ok(mut guard) = ready {
                        let mut eof = false;
                        loop {
                            match read(stdin_raw, &mut buf_stdin) {
                                Ok(0) => {
                                    eof = true;
                                    break;
                                }
                                Ok(n) => {
                                    let mfd = unsafe { borrow_fd(master_fd) };
                                    let mut off = 0;
                                    while off < n {
                                        match write(mfd, &buf_stdin[off..n]) {
                                            Ok(w) => off += w,
                                            Err(Errno::EINTR) => continue,
                                            Err(Errno::EAGAIN) => {
                                                tokio::task::yield_now().await;
                                            }
                                            Err(_) => {
                                                eof = true;
                                                break;
                                            }
                                        }
                                    }
                                    if eof {
                                        break;
                                    }
                                }
                                Err(Errno::EAGAIN) => break,
                                Err(Errno::EIO) => break,
                                Err(_) => {
                                    eof = true;
                                    break;
                                }
                            }
                        }
                        guard.clear_ready();
                        if eof {
                            break;
                        }
                    }
                }
                result = socket_listener.accept() => {
                    if let Ok((stream, _)) = result {
                        let mfd = master_fd;
                        tokio::spawn(async move {
                            handle_socket_client(stream, mfd).await;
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

        drain_stdout_pending(
            &stdout_async,
            stdout_fd,
            &mut stdout_pending,
            std::time::Duration::from_secs(2),
        )
        .await;

        bridge_state.shutdown().await;
        let _ = std::fs::remove_file(&socket_path);

        if CHILD_EXITED.load(Ordering::SeqCst) {
            CHILD_EXIT_CODE.load(Ordering::SeqCst)
        } else {
            let pid = CHILD_PID.load(Ordering::SeqCst);
            if pid > 0 {
                let _ = signal::kill(Pid::from_raw(pid), Signal::SIGTERM);
                match waitpid(Pid::from_raw(pid), None) {
                    Ok(WaitStatus::Exited(_, code)) => code,
                    Ok(WaitStatus::Signaled(_, sig, _)) => 128 + sig as i32,
                    _ => 1,
                }
            } else {
                1
            }
        }
    })
}

async fn drain_master(
    master_fd_async: &tokio::io::unix::AsyncFd<RawFd>,
    stdout_async: &tokio::io::unix::AsyncFd<RawFd>,
    stdout_fd: RawFd,
    pending: &mut Vec<u8>,
    buf: &mut [u8],
) {
    let fd = *master_fd_async.get_ref();
    for _ in 0..100 {
        tokio::select! {
            biased;
            w = stdout_async.writable(), if !pending.is_empty() => {
                if let Ok(mut guard) = w {
                    flush_stdout_nonblock(stdout_fd, pending);
                    if !pending.is_empty() {
                        guard.clear_ready();
                    }
                }
            }
            r = tokio::time::timeout(
                std::time::Duration::from_millis(50),
                master_fd_async.readable(),
            ) => {
                match r {
                    Ok(Ok(mut guard)) => {
                        let mut saw_eof = false;
                        loop {
                            match read(fd, buf) {
                                Ok(0) => {
                                    saw_eof = true;
                                    break;
                                }
                                Ok(n) => {
                                    pending.extend_from_slice(&buf[..n]);
                                    flush_stdout_nonblock(stdout_fd, pending);
                                }
                                Err(Errno::EAGAIN) => break,
                                Err(Errno::EIO) => break,
                                Err(_) => {
                                    saw_eof = true;
                                    break;
                                }
                            }
                        }
                        guard.clear_ready();
                        if saw_eof {
                            drain_stdout_pending(
                                stdout_async,
                                stdout_fd,
                                pending,
                                std::time::Duration::from_secs(2),
                            )
                            .await;
                            return;
                        }
                    }
                    _ => break,
                }
            }
        }
    }
    drain_stdout_pending(
        stdout_async,
        stdout_fd,
        pending,
        std::time::Duration::from_secs(2),
    )
    .await;
}

async fn handle_socket_client(stream: tokio::net::UnixStream, master_fd: RawFd) {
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
                let fd = unsafe { borrow_fd(master_fd) };
                match write(fd, text.as_bytes()) {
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
                let pid = CHILD_PID.load(Ordering::SeqCst);
                let alive = !CHILD_EXITED.load(Ordering::SeqCst);
                let resp =
                    format!("{{\"ok\":true,\"alive\":{},\"pid\":{}}}\n", alive, pid);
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
