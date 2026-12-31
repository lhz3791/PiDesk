//! OS-specific child process tree isolation and cleanup for spawned `pi` agents.
//! Linux isolates each agent in its own process group and walks `/proc` to catch
//! detached MCP servers; Windows binds the tree to a kill-on-close Job Object.
use std::{
    io,
    process::{Child, Command},
};

#[cfg(unix)]
use std::{
    collections::{HashMap, HashSet},
    os::unix::process::CommandExt,
};
#[cfg(target_os = "linux")]
use std::fs;

pub struct ProcessTree {
    #[cfg(target_os = "windows")]
    job: Option<WinJob>,
}

impl ProcessTree {
    pub fn prepare(cmd: &mut Command) {
        #[cfg(unix)]
        cmd.process_group(0);
        #[cfg(not(unix))]
        let _ = cmd;
    }

    /// Spawns a long-lived child process. On Linux, dispatches `fork`/`exec`
    /// through a single persistent OS thread so children that set
    /// `PR_SET_PDEATHSIG` (such as Grok Build CLI) are not killed when a
    /// short-lived worker thread (e.g. Tokio's `spawn_blocking` pool) exits.
    pub fn spawn(mut cmd: Command) -> io::Result<Child> {
        Self::prepare(&mut cmd);
        #[cfg(target_os = "linux")]
        {
            spawn_on_persistent_thread(cmd)
        }
        #[cfg(not(target_os = "linux"))]
        {
            cmd.spawn()
        }
    }

    pub fn attach(child: &Child) -> Self {
        #[cfg(target_os = "windows")]
        {
            Self {
                job: WinJob::create_for(child),
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = child;
            Self {}
        }
    }

    pub fn snapshot(&self, child: &Child) -> TreeSnapshot {
        #[cfg(unix)]
        {
            let root_pid = child.id() as i32;
            TreeSnapshot {
                root_pid,
                descendants: descendant_pids(root_pid),
            }
        }
        #[cfg(not(unix))]
        {
            let _ = child;
            TreeSnapshot {}
        }
    }

    pub fn request_terminate(&self, snapshot: &TreeSnapshot) {
        #[cfg(target_os = "linux")]
        signal_tree(
            snapshot.root_pid,
            &snapshot.descendants,
            rustix::process::Signal::TERM,
        );
        #[cfg(target_os = "macos")]
        signal_tree(snapshot.root_pid, &snapshot.descendants, libc::SIGTERM);
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let _ = snapshot;
    }

    pub fn force_kill(self, child: &mut Child, snapshot: &TreeSnapshot) {
        #[cfg(target_os = "linux")]
        {
            let _ = child;
            signal_tree(
                snapshot.root_pid,
                &snapshot.descendants,
                rustix::process::Signal::KILL,
            );
        }
        #[cfg(target_os = "macos")]
        {
            let _ = child;
            signal_tree(snapshot.root_pid, &snapshot.descendants, libc::SIGKILL);
        }
        #[cfg(target_os = "windows")]
        {
            let _ = snapshot;
            if let Some(job) = self.job {
                job.terminate();
            }
            let _ = child.kill();
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = snapshot;
            let _ = child.kill();
        }
    }

    pub fn cleanup_after_exit(self) {
        #[cfg(target_os = "windows")]
        if let Some(job) = self.job {
            job.terminate();
        }
    }
}

pub struct TreeSnapshot {
    #[cfg(unix)]
    root_pid: i32,
    #[cfg(unix)]
    descendants: Vec<i32>,
}

#[cfg(target_os = "linux")]
fn spawn_on_persistent_thread(cmd: Command) -> io::Result<Child> {
    use std::sync::{mpsc, LazyLock};
    type Job = (Command, mpsc::SyncSender<io::Result<Child>>);
    static SPAWNER: LazyLock<mpsc::Sender<Job>> = LazyLock::new(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        std::thread::Builder::new()
            .name("pidesk-spawner".into())
            .spawn(move || {
                while let Ok((mut cmd, reply)) = rx.recv() {
                    let _ = reply.send(cmd.spawn());
                }
            })
            .expect("spawn persistent process launcher thread");
        tx
    });
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    SPAWNER
        .send((cmd, reply_tx))
        .map_err(|_| io::Error::other("persistent spawner thread exited"))?;
    reply_rx
        .recv()
        .map_err(|_| io::Error::other("persistent spawner dropped reply"))?
}

/// Walks `/proc` to find descendant PIDs of `root_pid` (bottom-up order).
/// Zero subprocess overhead, and catches detached MCP servers that escaped
/// `pi`'s own process group.
#[cfg(target_os = "linux")]
fn descendant_pids(root_pid: i32) -> Vec<i32> {
    let mut children: HashMap<i32, Vec<i32>> = HashMap::new();
    let Ok(entries) = fs::read_dir("/proc") else {
        return Vec::new();
    };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(pid) = name.parse::<i32>() else {
            continue;
        };
        let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        // Field 2 is `(comm)` which may contain spaces/parens; split on last `)`.
        let Some((_, rest)) = stat.rsplit_once(") ") else {
            continue;
        };
        let mut fields = rest.split_whitespace();
        let _state = fields.next();
        if let Some(ppid) = fields.next().and_then(|s| s.parse::<i32>().ok()) {
            children.entry(ppid).or_default().push(pid);
        }
    }
    let mut visited = HashSet::new();
    let mut queue = vec![root_pid];
    let mut result = Vec::new();
    while let Some(pid) = queue.pop() {
        if let Some(kids) = children.get(&pid) {
            for &kid in kids {
                if kid != root_pid && visited.insert(kid) {
                    result.push(kid);
                    queue.push(kid);
                }
            }
        }
    }
    result.reverse();
    result
}

#[cfg(target_os = "linux")]
fn signal_tree(root_pid: i32, descendants: &[i32], signal: rustix::process::Signal) {
    for &pid in descendants {
        if let Some(target) = rustix::process::Pid::from_raw(pid) {
            let _ = rustix::process::kill_process(target, signal);
        }
    }
    if let Some(pid) = rustix::process::Pid::from_raw(root_pid) {
        let _ = rustix::process::kill_process_group(pid, signal);
    }
}

/// Lists descendant PIDs on macOS via POSIX `ps` (bottom-up order).
#[cfg(target_os = "macos")]
fn descendant_pids(root_pid: i32) -> Vec<i32> {
    let Ok(output) = Command::new("/bin/ps").args(["-axo", "pid=,ppid="]).output() else {
        return Vec::new();
    };
    let mut children: HashMap<i32, Vec<i32>> = HashMap::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let mut fields = line.split_whitespace();
        let (Some(pid), Some(ppid)) = (
            fields.next().and_then(|s| s.parse::<i32>().ok()),
            fields.next().and_then(|s| s.parse::<i32>().ok()),
        ) else {
            continue;
        };
        children.entry(ppid).or_default().push(pid);
    }
    let mut visited = HashSet::new();
    let mut queue = vec![root_pid];
    let mut result = Vec::new();
    while let Some(pid) = queue.pop() {
        if let Some(kids) = children.get(&pid) {
            for &kid in kids {
                if kid != root_pid && visited.insert(kid) {
                    result.push(kid);
                    queue.push(kid);
                }
            }
        }
    }
    result.reverse();
    result
}

#[cfg(target_os = "macos")]
fn signal_tree(root_pid: i32, descendants: &[i32], signal: libc::c_int) {
    unsafe {
        for &pid in descendants {
            let _ = libc::kill(pid, signal);
        }
        let _ = libc::killpg(root_pid, signal);
    }
}

#[cfg(target_os = "windows")]
struct WinJob(windows_sys::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
// SAFETY: Win32 job object handles are process-global kernel handles safe to send and share.
unsafe impl Send for WinJob {}
#[cfg(target_os = "windows")]
unsafe impl Sync for WinJob {}

#[cfg(target_os = "windows")]
impl WinJob {
    fn create_for(child: &Child) -> Option<Self> {
        use std::{mem, os::windows::io::AsRawHandle, ptr};
        use windows_sys::Win32::{
            Foundation::{CloseHandle, HANDLE},
            System::JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
        };
        unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 || AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) == 0 {
                CloseHandle(job);
                return None;
            }
            Some(Self(job))
        }
    }

    fn terminate(&self) {
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        unsafe {
            let _ = TerminateJobObject(self.0, 1);
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for WinJob {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::CloseHandle;
        unsafe {
            CloseHandle(self.0);
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::{process::Stdio, thread, time::Duration};

    #[test]
    fn spawned_child_with_pdeathsig_survives_caller_thread_exit() {
        let mut child = thread::spawn(|| {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", "sleep 5"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            // SAFETY: `prctl(PR_SET_PDEATHSIG, SIGTERM)` is async-signal-safe.
            unsafe {
                cmd.pre_exec(|| {
                    if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            ProcessTree::spawn(cmd).unwrap()
        })
        .join()
        .unwrap();

        // Give the kernel time to deliver PR_SET_PDEATHSIG if the child were
        // attached to the exited caller thread instead of the persistent spawner.
        thread::sleep(Duration::from_millis(150));
        let status = child.try_wait().unwrap();
        let _ = child.kill();
        let _ = child.wait();
        assert!(
            status.is_none(),
            "child exited after caller thread returned: {status:?}"
        );
    }
}
