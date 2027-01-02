//! Give the first foreground session priority over sidebar discovery and standby prewarming.
use crate::{
    agent::Agents,
    harness::HarnessId,
    kernel::{self, SyncContext},
};
use serde_json::json;
use std::{
    collections::{HashSet, VecDeque},
    path::Path,
    sync::{atomic::Ordering::SeqCst, Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

const WORKERS: usize = 2;
const STARTUP_GRACE: Duration = Duration::from_secs(1);
type Job = (HarnessId, String);

#[derive(Default)]
struct Queue {
    pending: VecDeque<Job>,
    running: HashSet<Job>,
    foreground: String,
    workers: usize,
    opening: usize,
}

impl Queue {
    fn add(&mut self, job: Job) {
        if !self.running.contains(&job) && !self.pending.contains(&job) {
            self.pending.push_back(job);
        }
    }

    fn reserve_worker(&mut self) -> bool {
        if self.workers >= WORKERS || self.workers >= self.pending.len() + self.running.len() {
            return false;
        }
        self.workers += 1;
        true
    }

    fn take(&mut self) -> Option<Job> {
        // A project selected while other folders were queued jumps ahead.
        let idx = self
            .pending
            .iter()
            .position(|(_, cwd)| *cwd == self.foreground)
            .unwrap_or(0);
        let job = self.pending.remove(idx)?;
        self.running.insert(job.clone());
        Some(job)
    }
}

pub(super) struct Listings {
    queue: Arc<Mutex<Queue>>,
    idle: Arc<Condvar>,
    start_after: Instant,
}

impl Default for Listings {
    fn default() -> Self {
        Self {
            queue: Arc::default(),
            idle: Arc::default(),
            start_after: Instant::now() + STARTUP_GRACE,
        }
    }
}

// A timer alone cannot tell when the foreground handshake has finished.
// Pause only new discovery jobs. Active sessions and concurrent opens proceed.
#[must_use]
pub(super) struct Opening<'a>(&'a Listings);

impl Drop for Opening<'_> {
    fn drop(&mut self) {
        let mut queue = self.0.queue.lock().unwrap();
        queue.opening -= 1;
        if queue.opening == 0 {
            self.0.idle.notify_all();
        }
    }
}

fn wait_for_openings<'a>(pending: &'a Mutex<Queue>, idle: &Condvar) -> MutexGuard<'a, Queue> {
    idle.wait_while(pending.lock().unwrap(), |q| q.opening > 0)
        .unwrap()
}

impl Listings {
    pub(super) fn prewarm_startup(agents: &Arc<Agents>, profile: &Path) {
        let Some((harness, cwd)) = crate::settings::startup_prewarm_target(profile) else {
            return;
        };
        let host = Arc::downgrade(agents);
        thread::spawn(move || {
            let Some(host) = host.upgrade() else { return };
            if host.draining.load(SeqCst) {
                return;
            }
            if kernel::registry()
                .get(harness)
                .policy()
                .syncs_remote_sessions
            {
                host.acp_sessions.mark_synced(harness, &cwd);
            }
            let reserve = host.reserve_standby(harness, &cwd);
            sync(&host, harness, &cwd, reserve);
        });
    }

    pub(super) fn opening(&self) -> Opening<'_> {
        self.queue.lock().unwrap().opening += 1;
        Opening(self)
    }

    pub(super) fn retain(&self, roots: &[String]) {
        self.queue
            .lock()
            .unwrap()
            .pending
            .retain(|(_, cwd)| roots.contains(cwd));
    }

    pub(super) fn schedule(&self, agents: &Arc<Agents>, cwd: &str, foreground: bool) {
        let mut queue = self.queue.lock().unwrap();
        if foreground {
            queue.foreground = cwd.to_owned();
        }
        for driver in kernel::registry().visible() {
            let id = driver.id();
            let policy = driver.policy();
            if policy.syncs_remote_sessions {
                if agents.acp_sessions.mark_synced(id, cwd) {
                    queue.add((id, cwd.to_owned()));
                }
            } else if foreground && policy.supports_standby && agents.needs_standby(id, cwd) {
                queue.add((id, cwd.to_owned()));
            }
        }
        self.spawn_workers(&mut queue, agents);
    }

    pub(super) fn warm_foreground(&self, agents: &Arc<Agents>, cwd: &str) {
        agents.standby.retain_cwd(cwd);
        let mut queue = self.queue.lock().unwrap();
        queue.foreground = cwd.to_owned();
        for id in kernel::registry().standby_ids() {
            if agents.needs_standby(id, cwd) {
                queue.add((id, cwd.to_owned()));
            }
        }
        self.spawn_workers(&mut queue, agents);
    }

    fn spawn_workers(&self, queue: &mut Queue, agents: &Arc<Agents>) {
        while queue.reserve_worker() {
            let pending = self.queue.clone();
            let idle = self.idle.clone();
            let host = Arc::downgrade(agents);
            let start_after = self.start_after;
            thread::spawn(move || {
                thread::sleep(start_after.saturating_duration_since(Instant::now()));
                while let Some(host) = host.upgrade() {
                    let (job, reserve) = {
                        let mut queue = wait_for_openings(&pending, &idle);
                        if host.draining.load(SeqCst) {
                            queue.pending.clear();
                        }
                        let Some(job) = queue.take() else {
                            queue.workers -= 1;
                            return;
                        };
                        let ticket = (job.1 == queue.foreground)
                            .then(|| host.reserve_standby(job.0, &job.1))
                            .flatten();
                        (job, ticket)
                    };
                    sync(&host, job.0, &job.1, reserve);
                    pending.lock().unwrap().running.remove(&job);
                }
            });
        }
    }
}

fn sync(
    agents: &Agents,
    id: HarnessId,
    cwd: &str,
    reservation: Option<kernel::Reservation>,
) {
    if agents.draining.load(SeqCst) {
        return;
    }
    let notify = || {
        agents
            .events
            .emit("pi:sessions-changed", json!({"cwd": cwd}));
    };
    let _ = kernel::registry().get(id).sync_and_warm(
        SyncContext {
            cwd,
            acp_sessions: &agents.acp_sessions,
            tools: &agents.tools,
            runtimes: &agents.runtimes,
            reservation,
            draining: &agents.draining,
        },
        &notify,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidebar_waits_for_all_opens_including_a_failed_attempt() {
        use std::sync::mpsc;

        let listings = Listings::default();
        let first = listings.opening();
        let (tx, rx) = mpsc::channel();
        let job = (HarnessId::Grok, "/here".into());
        listings.queue.lock().unwrap().add(job.clone());
        thread::scope(|scope| {
            scope.spawn(|| {
                let mut guard = wait_for_openings(&listings.queue, &listings.idle);
                tx.send(guard.take()).unwrap();
            });
            let failed_open = || -> Result<(), ()> {
                let _opening = listings.opening();
                drop(first);
                assert_eq!(listings.queue.lock().unwrap().opening, 1);
                assert!(rx.try_recv().is_err());
                Err(())
            };
            assert!(failed_open().is_err());
            assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), Some(job));
        });
    }

    #[test]
    fn five_workspaces_share_two_listing_workers() {
        let mut queue = Queue::default();
        let remote_count = kernel::registry()
            .visible()
            .iter()
            .filter(|d| d.policy().syncs_remote_sessions)
            .count();
        for i in 0..5 {
            for driver in kernel::registry().visible() {
                if driver.policy().syncs_remote_sessions {
                    queue.add((driver.id(), format!("/workspace-{i}")));
                }
            }
        }
        assert!(queue.reserve_worker());
        assert!(queue.reserve_worker());
        queue.take().unwrap();
        queue.take().unwrap();
        assert!(!queue.reserve_worker());
        assert_eq!(queue.pending.len(), 5 * remote_count - 2);
    }

    #[test]
    fn foreground_jumps_queue_without_duplicate_or_closed_workspace_jobs() {
        let listings = Listings::default();
        let add = |cwd: &str| {
            listings
                .queue
                .lock()
                .unwrap()
                .add((HarnessId::Grok, cwd.into()))
        };
        add("/other");
        add("/closed");
        add("/active");
        add("/active");
        listings.retain(&["/active".into(), "/other".into()]);
        {
            let mut q = listings.queue.lock().unwrap();
            q.foreground = "/active".into();
            assert_eq!(q.take().unwrap().1, "/active");
        }
        add("/active");
        let mut q = listings.queue.lock().unwrap();
        assert_eq!(q.take().unwrap().1, "/other");
        assert!(q.take().is_none());
    }

    #[test]
    fn warm_foreground_requeues_standby_for_already_synced_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let cli = std::process::Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        let node = std::path::PathBuf::from(String::from_utf8(cli.stdout).unwrap().trim());
        let tools = Arc::new(crate::tools::Tools::new(dir.path().into(), node).unwrap());
        let agents = Agents::new(crate::service::Events::default(), tools);
        let cwd = dir.path().to_str().unwrap();
        // Simulate a workspace already discovered in the sidebar earlier.
        assert!(agents.acp_sessions.mark_synced(HarnessId::OpenCode, cwd));
        assert!(agents.acp_sessions.mark_synced(HarnessId::Grok, cwd));
        assert!(!agents.acp_sessions.mark_synced(HarnessId::OpenCode, cwd));

        let listings = Listings {
            queue: Arc::default(),
            idle: Arc::default(),
            start_after: Instant::now() + Duration::from_secs(60),
        };
        listings.warm_foreground(&agents, cwd);
        let q = listings.queue.lock().unwrap();
        assert_eq!(q.foreground, cwd);
        for id in kernel::registry().standby_ids() {
            assert!(
                q.pending.contains(&(id, cwd.to_owned())),
                "missing standby job for {id:?}"
            );
        }
        // Stop waiting workers cleanly on drop by draining.
        agents.draining.store(true, SeqCst);
    }
}
