//! LAN WebSocket listener for low-latency direct mobile connections.
use super::RemoteHost;
use std::{
    io::ErrorKind,
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc, Arc,
    },
    thread,
    time::Duration,
};
use tungstenite::{accept, Message};

pub(super) fn lan_addresses(port: u16) -> Vec<String> {
    #[cfg(windows)]
    let addresses = super::windows_lan::addresses();
    #[cfg(unix)]
    let addresses = super::unix_lan::addresses();
    addresses
        .into_iter()
        .take(4)
        .map(|ip| format!("{ip}:{port}"))
        .collect()
}

pub struct LanServer {
    stop: Arc<AtomicBool>,
    pub port: u16,
    handle: Option<thread::JoinHandle<()>>,
}

impl LanServer {
    pub fn start(host: Arc<RemoteHost>, port: u16) -> anyhow::Result<Self> {
        let listener = TcpListener::bind(("0.0.0.0", port))?;
        let actual_port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();
        let handle = thread::spawn(move || {
            while !stop_flag.load(SeqCst) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        let host = host.clone();
                        let conn_stop = stop_flag.clone();
                        thread::spawn(move || handle_lan_stream(host, stream, conn_stop));
                    }
                    Err(err) if err.kind() == ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => {
                        if stop_flag.load(SeqCst) {
                            break;
                        }
                        thread::sleep(Duration::from_millis(100));
                    }
                }
            }
        });
        Ok(Self {
            stop,
            port: actual_port,
            handle: Some(handle),
        })
    }

    pub fn stop(&mut self) {
        self.stop.store(true, SeqCst);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for LanServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn handle_lan_stream(host: Arc<RemoteHost>, stream: TcpStream, stop: Arc<AtomicBool>) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let Ok(mut ws) = accept(stream) else { return };

    let (out_tx, out_rx) = mpsc::sync_channel::<String>(256);
    let mut session = host.new_connection("lan", out_tx);

    loop {
        if stop.load(SeqCst) || session.is_closed() {
            let _ = ws.close(None);
            break;
        }
        while let Ok(text) = out_rx.try_recv() {
            if ws.send(Message::Text(text.into())).is_err() {
                session.close();
                return;
            }
        }
        match ws.read() {
            Ok(Message::Text(text)) => {
                if !session.on_frame(text.as_str()) {
                    let _ = ws.close(None);
                    break;
                }
            }
            Ok(Message::Ping(data)) => {
                let _ = ws.send(Message::Pong(data));
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(err))
                if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => break,
        }
    }
    session.close();
}
