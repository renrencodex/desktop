//! Local-only diagnostics. The watchdog and disk I/O must not depend on the WebView event loop.
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::mpsc::{self, RecvTimeoutError, SyncSender},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use client_native::{DesktopUiPhase, DesktopUiPulse, NativeError};

const TIMEOUT: Duration = Duration::from_secs(16);
const MAX_LOG_BYTES: u64 = 128 * 1024;
const LOG_NAME: &str = "desktop-ui.log";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Event {
    Phase,
    Failed,
    Unresponsive,
    Resumed,
    Delayed,
    Credentials,
    Clipboard,
    Reload,
    EmergencyExit,
}

enum Message {
    Pulse(DesktopUiPulse),
    Native(Event, Duration),
}

pub(super) struct Monitor(SyncSender<Message>);

impl Monitor {
    pub(super) fn start(directory: Option<PathBuf>, version: String) -> Self {
        let (sender, receiver) = mpsc::sync_channel(16);
        // A missing log directory or worker is not a reason to prevent startup.
        if let Some(directory) = directory {
            let _ = std::thread::Builder::new()
                .name("desktop-ui-monitor".into())
                .spawn(move || {
                    let mut watch = Watchdog::new(Instant::now());
                    let mut recent = HashMap::new();
                    loop {
                        let message = receiver.recv_timeout(Duration::from_secs(2));
                        let now = Instant::now();
                        let native = match message {
                            Ok(Message::Pulse(pulse)) => watch.receive(now, pulse),
                            Ok(Message::Native(event, elapsed)) => Some((event, elapsed)),
                            Err(RecvTimeoutError::Timeout) => None,
                            Err(RecvTimeoutError::Disconnected) => break,
                        };
                        for (event, elapsed) in native.into_iter().chain(watch.check(now)) {
                            if recent.get(&event).is_some_and(|last| {
                                now.duration_since(*last) < Duration::from_secs(10)
                            }) {
                                continue;
                            }
                            recent.insert(event, now);
                            let line = watch.line(&version, event, elapsed);
                            let _ = append(&directory, &line);
                        }
                    }
                });
        }
        Self(sender)
    }

    pub(super) fn record(&self, event: Event) {
        let _ = self.0.try_send(Message::Native(event, Duration::ZERO));
    }

    pub(super) fn measure(&self, event: Event) -> CallTimer<'_> {
        CallTimer {
            sender: &self.0,
            event,
            started: Instant::now(),
        }
    }
}

pub(super) struct CallTimer<'a> {
    sender: &'a SyncSender<Message>,
    event: Event,
    started: Instant,
}

impl Drop for CallTimer<'_> {
    fn drop(&mut self) {
        let elapsed = self.started.elapsed();
        if elapsed >= Duration::from_millis(500) {
            let _ = self.sender.try_send(Message::Native(self.event, elapsed));
        }
    }
}

#[tauri::command]
pub(super) fn desktop_ui_pulse(
    webview: tauri::Webview,
    monitor: tauri::State<'_, Monitor>,
    request: DesktopUiPulse,
) -> Result<(), NativeError> {
    super::ensure_main_webview(webview.label())?;
    let _ = monitor.0.try_send(Message::Pulse(request));
    Ok(())
}

struct Watchdog {
    last: Instant,
    pulse: Option<DesktopUiPulse>,
    stalled: bool,
}

impl Watchdog {
    fn new(now: Instant) -> Self {
        Self {
            last: now,
            pulse: None,
            stalled: false,
        }
    }

    fn check(&mut self, now: Instant) -> Option<(Event, Duration)> {
        let elapsed = now.duration_since(self.last);
        if self.stalled
            || elapsed < TIMEOUT
            || self.pulse.is_some_and(|p| {
                !matches!(p.phase, DesktopUiPhase::Active | DesktopUiPhase::Restoring)
            })
        {
            return None;
        }
        self.stalled = true;
        Some((Event::Unresponsive, elapsed))
    }

    fn receive(&mut self, now: Instant, pulse: DesktopUiPulse) -> Option<(Event, Duration)> {
        let changed = self.pulse.is_none_or(|last| last.phase != pulse.phase);
        let elapsed = now.duration_since(self.last);
        self.pulse = Some(pulse);
        self.last = now;
        let resumed = std::mem::take(&mut self.stalled);
        if changed && pulse.phase == DesktopUiPhase::Failed {
            Some((Event::Failed, elapsed))
        } else if resumed {
            Some((Event::Resumed, elapsed))
        } else if pulse.lag_ms >= 1000 {
            Some((Event::Delayed, elapsed))
        } else if changed {
            Some((Event::Phase, elapsed))
        } else {
            None
        }
    }

    fn line(&self, version: &str, event: Event, elapsed: Duration) -> String {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let mut line = format!(
            "unix={timestamp} version={version} os={} event={event:?} elapsed_ms={}",
            std::env::consts::OS,
            elapsed.as_millis(),
        );
        if let Some(pulse) = self.pulse {
            line.push_str(&format!(
                " phase={:?} lag_ms={} diff_lines={} tree_rows={}",
                pulse.phase, pulse.lag_ms, pulse.diff_lines, pulse.tree_rows,
            ));
        }
        line.push('\n');
        line
    }
}

fn append(directory: &Path, line: &str) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let path = directory.join(LOG_NAME);
    if let Ok(metadata) = fs::symlink_metadata(&path) {
        if !metadata.is_file() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        if metadata.len() + line.len() as u64 > MAX_LOG_BYTES {
            let backup = directory.join("desktop-ui.previous.log");
            if backup.try_exists()? {
                fs::remove_file(&backup)?;
            }
            fs::rename(&path, backup)?;
        }
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)?.write_all(line.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pulse(phase: DesktopUiPhase) -> DesktopUiPulse {
        DesktopUiPulse {
            phase,
            lag_ms: 0,
            tree_rows: 5_000,
            diff_lines: 200_000,
        }
    }

    #[test]
    fn detects_a_missing_foreground_pulse_once_and_reports_recovery() {
        let start = Instant::now();
        let mut watch = Watchdog::new(start);
        let active = pulse(DesktopUiPhase::Active);
        watch.receive(start, active);
        assert!(
            watch
                .check(start + TIMEOUT - Duration::from_secs(1))
                .is_none()
        );
        assert_eq!(
            watch.check(start + TIMEOUT),
            Some((Event::Unresponsive, TIMEOUT))
        );
        assert!(watch.check(start + TIMEOUT * 2).is_none());
        assert_eq!(
            watch.receive(start + TIMEOUT * 2, active),
            Some((Event::Resumed, TIMEOUT * 2))
        );
        assert!(watch.receive(start + TIMEOUT * 3, active).is_none());
        let line = watch.line("0.2.51", Event::Resumed, TIMEOUT);
        assert!(line.ends_with("phase=Active lag_ms=0 diff_lines=200000 tree_rows=5000\n"));
    }

    #[test]
    fn expected_background_and_failed_states_do_not_trigger_stall_alarms() {
        for phase in [
            DesktopUiPhase::Suspended,
            DesktopUiPhase::Hidden,
            DesktopUiPhase::Failed,
        ] {
            let start = Instant::now();
            let mut watch = Watchdog::new(start);
            watch.receive(start, pulse(phase));
            assert!(watch.check(start + TIMEOUT * 100).is_none());
        }
    }

    #[test]
    fn keeps_at_most_one_previous_log() {
        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("rr-desktop-test-{}-{id}", std::process::id()));
        let first = "1".repeat(MAX_LOG_BYTES as usize);
        let second = "2".repeat(MAX_LOG_BYTES as usize);
        append(&dir, &first).unwrap();
        append(&dir, &second).unwrap();
        append(&dir, "third\n").unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        assert_eq!(fs::read_to_string(dir.join(LOG_NAME)).unwrap(), "third\n");
        assert_eq!(
            fs::read_to_string(dir.join("desktop-ui.previous.log")).unwrap(),
            second
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
