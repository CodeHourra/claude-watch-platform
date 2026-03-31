//! cw — transparent PTY proxy for Claude/Codex with Bridge remote input.

use std::env;
use std::path::PathBuf;
use std::process;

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

    let agent = &agent_args[0];
    if agent != "claude" && agent != "codex" {
        eprintln!("cw: unsupported agent '{}'. Use 'claude' or 'codex'.", agent);
        process::exit(1);
    }

    let _cli_args: Vec<String> = agent_args[1..].to_vec();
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

    // TODO: PTY creation, I/O relay, socket, registration (Tasks 6-9)
    eprintln!("[cw] skeleton ready, exiting");
}
