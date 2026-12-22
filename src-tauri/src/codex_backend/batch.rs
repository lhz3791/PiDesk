use super::*;

pub(super) fn spawn(bridge_rx: mpsc::Receiver<BridgeItem>, out_tx: mpsc::SyncSender<Incoming>) {
    // Batching thread reuses `stream_batch` for smooth WebKitGTK backpressure coalescing.
    thread::spawn(move || {
        let mut waiting_for_token = true;
        while let Ok(first) = bridge_rx.recv() {
            match first {
                BridgeItem::Dialog(req) => {
                    if out_tx.send(Incoming::Dialog(req)).is_err() {
                        return;
                    }
                }
                BridgeItem::Stderr(line) => {
                    if out_tx.send(Incoming::Stderr(line)).is_err() {
                        return;
                    }
                }
                BridgeItem::Closed => {
                    let _ = out_tx.send(Incoming::Closed);
                    return;
                }
                BridgeItem::Event(first_ev) => {
                    let until = Instant::now() + stream_batch::window(&first_ev);
                    let mut batch = Vec::new();
                    let mut received = 0;
                    let mut deferred: Option<BridgeItem> = None;
                    let mut next = Some(first_ev);
                    while let Some(record) = next {
                        if record["type"] == "message_start" {
                            waiting_for_token = true;
                        }
                        let first_token = waiting_for_token && stream_batch::has_token(&record);
                        let boundary = stream_batch::boundary(&record);
                        if first_token {
                            waiting_for_token = false;
                        }
                        stream_batch::push(&mut batch, record);
                        received += 1;
                        if first_token || boundary || received >= 128 || Instant::now() >= until {
                            break;
                        }
                        match bridge_rx
                            .recv_timeout(until.saturating_duration_since(Instant::now()))
                        {
                            Ok(BridgeItem::Event(ev)) => next = Some(ev),
                            Ok(other) => {
                                deferred = Some(other);
                                break;
                            }
                            Err(_) => break,
                        }
                    }
                    if !batch.is_empty() && out_tx.send(Incoming::Batch(batch)).is_err() {
                        return;
                    }
                    if let Some(item) = deferred {
                        match item {
                            BridgeItem::Dialog(req) => {
                                if out_tx.send(Incoming::Dialog(req)).is_err() {
                                    return;
                                }
                            }
                            BridgeItem::Stderr(line) => {
                                if out_tx.send(Incoming::Stderr(line)).is_err() {
                                    return;
                                }
                            }
                            BridgeItem::Closed => {
                                let _ = out_tx.send(Incoming::Closed);
                                return;
                            }
                            BridgeItem::Event(_) => {}
                        }
                    }
                }
            }
        }
    });
}
