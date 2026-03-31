//! SSE ring buffer + fan-out (matches Node `pushSseEvent` / `formatSseMessage`).

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::Mutex;
use tokio::sync::mpsc;

const SSE_BUFFER_SIZE: usize = 500;

#[derive(Clone, Debug)]
pub struct SseEntry {
    pub id: u64,
    pub event: String,
    pub data: String,
}

fn format_sse_message(entry: &SseEntry) -> String {
    let mut msg = format!("id: {}\n", entry.id);
    msg.push_str(&format!("event: {}\n", entry.event));
    for line in entry.data.split('\n') {
        msg.push_str(&format!("data: {}\n", line));
    }
    msg.push('\n');
    msg
}

struct SseHubInner {
    next_id: u64,
    buffer: VecDeque<SseEntry>,
    clients: Vec<mpsc::UnboundedSender<String>>,
}

pub struct SseHub {
    inner: Mutex<SseHubInner>,
}

impl Default for SseHub {
    fn default() -> Self {
        Self {
            inner: Mutex::new(SseHubInner {
                next_id: 0,
                buffer: VecDeque::with_capacity(SSE_BUFFER_SIZE),
                clients: Vec::new(),
            }),
        }
    }
}

impl SseHub {
    /// Push event to buffer and all connected clients. Returns assigned id.
    pub fn push(&self, event: &str, mut data: Value, session_id: Option<uuid::Uuid>) -> u64 {
        if let Some(sid) = session_id {
            data["sessionId"] = json!(sid.to_string());
        }
        let data_str = serde_json::to_string(&data).unwrap_or_else(|_| "{}".to_string());

        let mut g = self.inner.lock().expect("sse poisoned");
        g.next_id += 1;
        let id = g.next_id;
        let entry = SseEntry {
            id,
            event: event.to_string(),
            data: data_str,
        };
        if g.buffer.len() >= SSE_BUFFER_SIZE {
            g.buffer.pop_front();
        }
        g.buffer.push_back(entry.clone());
        let formatted = format_sse_message(&entry);
        g.clients.retain(|tx| tx.send(formatted.clone()).is_ok());
        id
    }

    /// Like Node sync on connect: new ids, not stored in ring buffer.
    pub fn send_direct_to(
        &self,
        tx: &mpsc::UnboundedSender<String>,
        event: &str,
        mut data: Value,
        session_id: Option<uuid::Uuid>,
    ) {
        if let Some(sid) = session_id {
            data["sessionId"] = json!(sid.to_string());
        }
        let data_str = serde_json::to_string(&data).unwrap_or_else(|_| "{}".to_string());
        let mut g = self.inner.lock().expect("sse poisoned");
        g.next_id += 1;
        let id = g.next_id;
        let entry = SseEntry {
            id,
            event: event.to_string(),
            data: data_str,
        };
        let _ = tx.send(format_sse_message(&entry));
    }

    /// Replay buffer; caller sends sync via [`Self::send_direct_to`], then [`Self::register_complete`].
    /// Returns (tx, rx, snapshot_id) where snapshot_id is next_id at replay time.
    pub fn register_begin(&self, last_event_id: Option<u64>) -> (mpsc::UnboundedSender<String>, mpsc::UnboundedReceiver<String>, u64) {
        let (tx, rx) = mpsc::unbounded_channel();
        let g = self.inner.lock().expect("sse poisoned");
        let snapshot_id = g.next_id;
        for entry in g.buffer.iter() {
            if let Some(lid) = last_event_id {
                if entry.id <= lid {
                    continue;
                }
            }
            let _ = tx.send(format_sse_message(entry));
        }
        (tx, rx, snapshot_id)
    }

    /// Finalize registration: replay any buffer events pushed between register_begin and now,
    /// then add client to fan-out list (no gap).
    pub fn register_complete(&self, tx: mpsc::UnboundedSender<String>, snapshot_id: u64) {
        let mut g = self.inner.lock().expect("sse poisoned");
        for entry in g.buffer.iter() {
            if entry.id > snapshot_id {
                let _ = tx.send(format_sse_message(entry));
            }
        }
        g.clients.push(tx);
    }

    /// Return buffered events since a given ID (for HTTP polling fallback).
    pub fn events_since(&self, since_id: Option<u64>) -> Vec<SseEntry> {
        let g = self.inner.lock().expect("sse poisoned");
        g.buffer
            .iter()
            .filter(|e| match since_id {
                Some(sid) => e.id > sid,
                None => true,
            })
            .cloned()
            .collect()
    }

    pub fn client_count(&self) -> usize {
        self.inner.lock().expect("sse poisoned").clients.len()
    }

    pub fn buffer_len(&self) -> usize {
        self.inner.lock().expect("sse poisoned").buffer.len()
    }
}
