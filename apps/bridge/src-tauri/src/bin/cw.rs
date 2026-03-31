//! cw — transparent PTY proxy for Claude/Codex with Bridge remote input.

use nix::libc;
use nix::pty::{openpty, OpenptyResult, Winsize};
use nix::sys::signal::{self, SigHandler, Signal};
use nix::sys::termios::{self, SetArg};
use nix::sys::wait::{waitpid, WaitPidFlag, WaitStatus};
use nix::unistd::{close, dup2, execvp, fork, read, setsid, write, ForkResult, Pid};
use std::env;
use std::ffi::CString;
use std::os::fd::{AsRawFd, BorrowedFd, RawFd};
use std::path::PathBuf;
use std::process;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};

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
        eprintln!("Usage: cw [--bridge HOST:PORT] <claude|codex> [args...]");
        process::exit(1);
    }

    let agent = agent_args[0].clone();
    if agent != "claude" && agent != "codex" {
        eprintln!(
            "cw: unsupported agent '{}'. Use 'claude' or 'codex'.",
            agent
        );
        process::exit(1);
    }

    let cli_args: Vec<String> = agent_args[1..].to_vec();
    let session_id = uuid::Uuid::new_v4();
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    eprintln!(
        "[cw] session={} agent={} cwd={}",
        session_id,
        agent,
        cwd.display()
    );
    if let Some(ref addr) = bridge_addr {
        eprintln!("[cw] bridge={}", addr);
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
        let master_fd_async =
            tokio::io::unix::AsyncFd::new(master_fd).expect("cw: AsyncFd failed");

        let socket_listener = {
            let _ = std::fs::remove_file(&socket_path);
            tokio::net::UnixListener::bind(&socket_path).expect("cw: failed to bind unix socket")
        };

        let bridge_state =
            BridgeConnection::start(bridge_addr, session_id, agent, cwd, &socket_path).await;

        let stdin_raw = libc::STDIN_FILENO;
        let stdin_async =
            tokio::io::unix::AsyncFd::new(stdin_raw).expect("cw: AsyncFd stdin failed");

        let stdout_fd = libc::STDOUT_FILENO;
        let mut buf_master = [0u8; 8192];
        let mut buf_stdin = [0u8; 4096];

        loop {
            if CHILD_EXITED.load(Ordering::SeqCst) {
                drain_master(&master_fd_async, stdout_fd, &mut buf_master).await;
                break;
            }

            if SIGWINCH_RECEIVED.swap(false, Ordering::SeqCst) {
                let ws = get_terminal_size();
                set_pty_size(master_fd, &ws);
            }

            tokio::select! {
                ready = master_fd_async.readable() => {
                    if let Ok(mut guard) = ready {
                        match read(master_fd, &mut buf_master) {
                            Ok(0) => break,
                            Ok(n) => {
                                let out = unsafe { borrow_fd(stdout_fd) };
                                let _ = write(out, &buf_master[..n]);
                            }
                            Err(nix::errno::Errno::EAGAIN | nix::errno::Errno::EIO) => {}
                            Err(_) => break,
                        }
                        guard.clear_ready();
                    }
                }
                ready = stdin_async.readable() => {
                    if let Ok(mut guard) = ready {
                        match read(stdin_raw, &mut buf_stdin) {
                            Ok(0) => break,
                            Ok(n) => {
                                let mfd = unsafe { borrow_fd(master_fd) };
                                let _ = write(mfd, &buf_stdin[..n]);
                            }
                            Err(nix::errno::Errno::EAGAIN) => {}
                            Err(_) => break,
                        }
                        guard.clear_ready();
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
            }
        }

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
    stdout_fd: RawFd,
    buf: &mut [u8],
) {
    for _ in 0..100 {
        match tokio::time::timeout(
            std::time::Duration::from_millis(50),
            master_fd_async.readable(),
        )
        .await
        {
            Ok(Ok(mut guard)) => {
                let fd = *master_fd_async.get_ref();
                match read(fd, buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let out = unsafe { borrow_fd(stdout_fd) };
                        let _ = write(out, &buf[..n]);
                    }
                    Err(_) => break,
                }
                guard.clear_ready();
            }
            _ => break,
        }
    }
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

impl BridgeConnection {
    async fn start(
        bridge_addr: Option<&str>,
        session_id: &uuid::Uuid,
        agent: &str,
        cwd: &PathBuf,
        socket_path: &str,
    ) -> Self {
        let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);

        if let Some(addr) = bridge_addr {
            let addr = addr.to_string();
            let sid = session_id.to_string();
            let agent = agent.to_string();
            let cwd_str = cwd.display().to_string();
            let sock = socket_path.to_string();
            tokio::spawn(bridge_loop(addr, sid, agent, cwd_str, sock, shutdown_rx));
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
) {
    let mut registered_addr: Option<String> = None;

    loop {
        if *shutdown_rx.borrow() {
            if let Some(ref addr) = registered_addr {
                let _ = bridge_unregister(addr, &session_id).await;
            }
            return;
        }

        if registered_addr.is_none() {
            if let Some(addr) = discover_bridge().await {
                match bridge_register(&addr, &session_id, &agent, &cwd, &socket_path).await {
                    Ok(_) => {
                        eprintln!("[cw] registered with bridge at {}", addr);
                        registered_addr = Some(addr);
                    }
                    Err(e) => {
                        eprintln!("[cw] register failed: {}", e);
                    }
                }
            }
        } else if let Some(ref addr) = registered_addr {
            if bridge_heartbeat(addr, &session_id).await.is_err() {
                eprintln!("[cw] heartbeat failed, will re-discover");
                registered_addr = None;
            }
        }

        tokio::select! {
            _ = tokio::time::sleep(std::time::Duration::from_secs(
                if registered_addr.is_some() { 10 } else { 3 }
            )) => {}
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    if let Some(ref addr) = registered_addr {
                        let _ = bridge_unregister(addr, &session_id).await;
                    }
                    return;
                }
            }
        }
    }
}

async fn bridge_loop(
    addr: String,
    session_id: String,
    agent: String,
    cwd: String,
    socket_path: String,
    mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
) {
    match bridge_register(&addr, &session_id, &agent, &cwd, &socket_path).await {
        Ok(_) => eprintln!("[cw] registered with bridge at {}", addr),
        Err(e) => eprintln!("[cw] register failed: {}", e),
    }

    loop {
        tokio::select! {
            _ = tokio::time::sleep(std::time::Duration::from_secs(10)) => {
                if let Err(e) = bridge_heartbeat(&addr, &session_id).await {
                    eprintln!("[cw] heartbeat failed: {}, retrying register", e);
                    let _ = bridge_register(&addr, &session_id, &agent, &cwd, &socket_path).await;
                }
            }
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    let _ = bridge_unregister(&addr, &session_id).await;
                    return;
                }
            }
        }
    }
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
