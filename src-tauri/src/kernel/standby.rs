//! Protocol-agnostic standby pool that retains warmed kernel processes for the
//! active workspace so the next foreground open skips daemon boot and lazy
//! runtime initialization. Each driver decides how to warm and validate its child.
use crate::harness::HarnessId;
use std::{
    any::Any,
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

const GRACE: Duration = Duration::from_secs(120);
const INIT_TIMEOUT: Duration = Duration::from_secs(15);

type Stamp = (u64, u64, SystemTime);
type Handoff = Arc<Mutex<Option<mpsc::SyncSender<Option<Box<dyn WarmProcess>>>>>>;

pub trait WarmProcess: Send + 'static {
    fn is_usable(&self) -> bool;
    /// Distinguishes incompatible launch modes for the same executable (for
    /// example, Pi launched with or without `--approve`).
    fn variant(&self) -> &str {
        ""
    }
    fn into_any(self: Box<Self>) -> Box<dyn Any + Send>;
}

fn stamp(executable: &Path) -> Option<Stamp> {
    let meta = executable.metadata().ok()?;
    Some((
        crate::sessions::file_identity(&meta),
        meta.len(),
        meta.modified().ok()?,
    ))
}

fn drop_async<T: Send + 'static>(value: T) {
    thread::spawn(move || drop(value));
}

struct InFlight {
    cwd: String,
    executable: PathBuf,
    stamp: Stamp,
    variant: String,
    handoff: Handoff,
}

struct Idle {
    process: Box<dyn WarmProcess>,
    cwd: String,
    executable: PathBuf,
    stamp: Stamp,
    variant: String,
    since: Instant,
}

impl Idle {
    fn usable(&self) -> bool {
        self.since.elapsed() < GRACE && self.process.is_usable()
    }
}

#[derive(Default)]
enum SlotState {
    #[default]
    Empty,
    Warming(InFlight),
    Ready(Idle),
}

#[derive(Default)]
struct Slot {
    generation: u64,
    state: SlotState,
}

#[derive(Default)]
pub struct Standby(Mutex<HashMap<HarnessId, Slot>>);

pub struct Reservation {
    standby: Arc<Standby>,
    harness: HarnessId,
    generation: u64,
}

pub struct WarmGuard {
    standby: Arc<Standby>,
    harness: HarnessId,
    generation: u64,
    cwd: String,
    executable: PathBuf,
    stamp: Stamp,
    variant: String,
    handoff: Handoff,
    finished: bool,
}

impl Standby {
    pub fn reserve(self: &Arc<Self>, harness: HarnessId) -> Reservation {
        let generation = self
            .0
            .lock()
            .unwrap()
            .entry(harness)
            .or_default()
            .generation;
        Reservation {
            standby: self.clone(),
            harness,
            generation,
        }
    }

    pub fn has_cwd(&self, harness: HarnessId, cwd: &str) -> bool {
        let slots = self.0.lock().unwrap();
        match slots.get(&harness).map(|s| &s.state) {
            Some(SlotState::Warming(inflight)) => inflight.cwd == cwd,
            Some(SlotState::Ready(idle)) => idle.cwd == cwd && idle.usable(),
            _ => false,
        }
    }

    pub fn claim(
        &self,
        harness: HarnessId,
        cwd: &str,
        executable: &Path,
        variant: &str,
    ) -> Option<Box<dyn WarmProcess>> {
        enum Action {
            CheckReady(Idle),
            WaitInFlight(mpsc::Receiver<Option<Box<dyn WarmProcess>>>),
            Miss,
        }
        let action = {
            let mut slots = self.0.lock().unwrap();
            let slot = slots.entry(harness).or_default();
            match &slot.state {
                SlotState::Ready(idle) if idle.cwd == cwd => {
                    slot.generation += 1;
                    match std::mem::take(&mut slot.state) {
                        SlotState::Ready(idle) => Action::CheckReady(idle),
                        _ => unreachable!(),
                    }
                }
                SlotState::Ready(_) => Action::Miss,
                SlotState::Warming(inflight)
                    if inflight.cwd == cwd
                        && inflight.executable == executable
                        && inflight.variant == variant
                        && stamp(executable) == Some(inflight.stamp) =>
                {
                    let (tx, rx) = mpsc::sync_channel(1);
                    *inflight.handoff.lock().unwrap() = Some(tx);
                    slot.generation += 1;
                    slot.state = SlotState::Empty;
                    Action::WaitInFlight(rx)
                }
                SlotState::Warming(_) => Action::Miss,
                SlotState::Empty => {
                    slot.generation += 1;
                    Action::Miss
                }
            }
        };
        match action {
            Action::CheckReady(idle) => {
                if idle.executable == executable
                    && idle.variant == variant
                    && stamp(executable) == Some(idle.stamp)
                    && idle.usable()
                {
                    Some(idle.process)
                } else {
                    // Dropping an obsolete process can wait on exit. Keep it off the open path.
                    drop_async(idle);
                    None
                }
            }
            Action::WaitInFlight(rx) => match rx.recv_timeout(INIT_TIMEOUT) {
                Ok(Some(process)) => {
                    if process.is_usable() && process.variant() == variant {
                        Some(process)
                    } else {
                        drop_async(process);
                        None
                    }
                }
                _ => None,
            },
            Action::Miss => None,
        }
    }

    pub fn invalidate(&self) {
        let stale: Vec<Idle> = {
            let mut slots = self.0.lock().unwrap();
            slots
                .values_mut()
                .filter_map(|slot| {
                    slot.generation += 1;
                    match std::mem::take(&mut slot.state) {
                        SlotState::Ready(idle) => Some(idle),
                        _ => None,
                    }
                })
                .collect()
        };
        if !stale.is_empty() {
            drop_async(stale);
        }
    }

    pub fn invalidate_harness(&self, harness: HarnessId) {
        let stale = {
            let mut slots = self.0.lock().unwrap();
            let slot = slots.entry(harness).or_default();
            slot.generation += 1;
            match std::mem::take(&mut slot.state) {
                SlotState::Ready(idle) => Some(idle),
                _ => None,
            }
        };
        if let Some(idle) = stale {
            drop_async(idle);
        }
    }

    pub fn retain_cwd(&self, cwd: &str) {
        let stale: Vec<Idle> = {
            let mut slots = self.0.lock().unwrap();
            slots
                .values_mut()
                .filter_map(|slot| {
                    let matches = match &slot.state {
                        SlotState::Ready(idle) => idle.cwd == cwd,
                        SlotState::Warming(inflight) => inflight.cwd == cwd,
                        SlotState::Empty => return None,
                    };
                    if matches {
                        return None;
                    }
                    slot.generation += 1;
                    match std::mem::take(&mut slot.state) {
                        SlotState::Ready(idle) => Some(idle),
                        _ => None,
                    }
                })
                .collect()
        };
        if !stale.is_empty() {
            drop_async(stale);
        }
    }

    pub fn reap(&self, force: bool) {
        let stale: Vec<Idle> = {
            let mut slots = self.0.lock().unwrap();
            slots
                .values_mut()
                .filter_map(|slot| {
                    if force {
                        slot.generation += 1;
                        return match std::mem::take(&mut slot.state) {
                            SlotState::Ready(idle) => Some(idle),
                            _ => None,
                        };
                    }
                    let expired = matches!(&slot.state, SlotState::Ready(idle) if !idle.usable());
                    if expired {
                        match std::mem::take(&mut slot.state) {
                            SlotState::Ready(idle) => Some(idle),
                            _ => None,
                        }
                    } else {
                        None
                    }
                })
                .collect()
        };
        drop(stale);
    }
}

impl Reservation {
    pub fn begin(self, executable: &Path, cwd: &str, variant: &str) -> Option<WarmGuard> {
        let stamp = stamp(executable)?;
        let handoff: Handoff = Arc::default();
        {
            let mut slots = self.standby.0.lock().unwrap();
            let slot = slots.entry(self.harness).or_default();
            if slot.generation != self.generation || !matches!(slot.state, SlotState::Empty) {
                return None;
            }
            slot.state = SlotState::Warming(InFlight {
                cwd: cwd.to_owned(),
                executable: executable.to_owned(),
                stamp,
                variant: variant.to_owned(),
                handoff: handoff.clone(),
            });
        }
        Some(WarmGuard {
            standby: self.standby,
            harness: self.harness,
            generation: self.generation,
            cwd: cwd.to_owned(),
            executable: executable.to_owned(),
            stamp,
            variant: variant.to_owned(),
            handoff,
            finished: false,
        })
    }
}

impl WarmGuard {
    pub fn is_abandoned(&self) -> bool {
        let slots = self.standby.0.lock().unwrap();
        // A foreground claim has already bumped generation and attached a waiter.
        if self.handoff.lock().unwrap().is_some() {
            return false;
        }
        slots
            .get(&self.harness)
            .is_none_or(|slot| slot.generation != self.generation)
    }

    pub fn finish(mut self, process: Box<dyn WarmProcess>) {
        self.finished = true;
        let usable = process.is_usable() && process.variant() == self.variant;
        let (waiter, returned) = {
            let mut slots = self.standby.0.lock().unwrap();
            if let Some(tx) = self.handoff.lock().unwrap().take() {
                (Some(tx), process)
            } else {
                let slot = slots.entry(self.harness).or_default();
                if usable
                    && slot.generation == self.generation
                    && matches!(slot.state, SlotState::Warming(_))
                {
                    slot.state = SlotState::Ready(Idle {
                        process,
                        cwd: std::mem::take(&mut self.cwd),
                        executable: std::mem::take(&mut self.executable),
                        stamp: self.stamp,
                        variant: std::mem::take(&mut self.variant),
                        since: Instant::now(),
                    });
                    return;
                }
                if slot.generation == self.generation && matches!(slot.state, SlotState::Warming(_))
                {
                    slot.state = SlotState::Empty;
                }
                (None, process)
            }
        };
        if let Some(tx) = waiter {
            let payload = if usable {
                Some(returned)
            } else {
                drop_async(returned);
                None
            };
            if let Err(mpsc::SendError(Some(process))) = tx.send(payload) {
                drop_async(process);
            }
        } else {
            drop_async(returned);
        }
    }
}

impl Drop for WarmGuard {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        let waiter = {
            let mut slots = self.standby.0.lock().unwrap();
            if let Some(slot) = slots.get_mut(&self.harness) {
                if slot.generation == self.generation
                    && matches!(slot.state, SlotState::Warming(_))
                {
                    slot.state = SlotState::Empty;
                }
            }
            self.handoff.lock().unwrap().take()
        };
        // Dropping the sender immediately wakes any waiting foreground claim().
        drop(waiter);
    }
}

#[cfg(test)]
mod tests;
