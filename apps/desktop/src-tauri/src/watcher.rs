//! Its own connection to the runtime, for the menu bar and notifications. Independent of the window,
//! because macOS slows a hidden page down.

use crate::paths::socket_path;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::thread;
use std::time::Duration;

const RETRY: Duration = Duration::from_secs(3);

/// How many agents work and how many wait for the owner.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Counts {
    pub working: usize,
    pub waiting: usize,
}

#[derive(Debug, PartialEq)]
pub struct Notice {
    pub title: String,
    pub body: String,
}

#[derive(Default)]
struct Board {
    /// Open questions, by approval id.
    open: HashSet<String>,
    /// Running and waiting runs: id to agent name and whether it waits.
    runs: HashMap<String, (String, bool)>,
    /// Last known status of goals, by id.
    goals: HashMap<String, String>,
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

impl Board {
    fn counts(&self) -> Counts {
        let waiting = self.runs.values().filter(|(_, waiting)| *waiting).count();
        Counts { working: self.runs.len() - waiting, waiting }
    }

    /// Takes one line of the runtime. Returns what is worth a notification.
    fn read(&mut self, line: &str) -> Option<Notice> {
        let message: Value = serde_json::from_str(line).ok()?;
        if let Some(active) = message["result"]["active"].as_array() {
            active.iter().for_each(|run| self.run_changed(run));
            // Questions from before this app started count, but are not news worth one notification each.
            let open = message["result"]["approvals"].as_array().map_or(&[][..], |list| list);
            let fresh = open.iter().filter(|approval| self.open.insert(text(approval, "id").to_string())).count();
            return (fresh > 0).then(|| Notice {
                title: "Agents need you".into(),
                body: format!("{fresh} open question{}.", if fresh == 1 { "" } else { "s" }),
            });
        }
        if message["goal"].is_object() {
            return self.goal_changed(&message["goal"]);
        }
        let event = &message["event"]["event"];
        match text(event, "type") {
            "approval_changed" => self.approval_changed(&event["approval"]),
            "run_changed" => {
                let run = &event["run"];
                self.run_changed(run);
                if !text(run, "goal_id").is_empty() {
                    return None; // One step of many. The goal says when it needs the owner.
                }
                let title = match text(run, "status") {
                    "done" => "is done",
                    "failed" => "could not finish",
                    "interrupted" => "was interrupted",
                    // Every other stop was the owner's own. The text is from `describeEnd` in the runtime.
                    "stopped" if text(run, "result").contains("was not answered") => "was stopped, a question was not answered",
                    _ => return None,
                };
                Some(Notice { title: format!("{} {title}", text(run, "agent_name")), body: first_line(text(run, "instruction")) })
            }
            _ => None,
        }
    }

    fn approval_changed(&mut self, approval: &Value) -> Option<Notice> {
        let id = text(approval, "id");
        if text(approval, "status") != "pending" {
            self.open.remove(id);
            return None;
        }
        let agent = self.runs.get(text(approval, "run_id")).map_or("An agent", |(name, _)| name);
        let notice = Notice { title: format!("{agent} needs you"), body: format!("Asks to use {}.", text(approval, "tool")) };
        self.open.insert(id.to_string()).then_some(notice)
    }

    /// Only when a goal starts to wait for the owner, and not when the owner made it wait.
    fn goal_changed(&mut self, goal: &Value) -> Option<Notice> {
        let status = text(goal, "status");
        let before = self.goals.insert(text(goal, "id").into(), status.into());
        if before.as_deref() == Some(status) {
            return None;
        }
        let title = match status {
            "proposed" if goal["tasks"].as_array().is_some_and(|tasks| tasks.is_empty()) => "A question about your goal",
            "proposed" => "A plan is ready for you",
            "review" => "A goal is ready for your review",
            "paused" if !text(goal, "note").contains("by you") && !text(goal, "note").contains("You stopped") => "A goal needs you",
            _ => return None,
        };
        Some(Notice { title: title.into(), body: first_line(text(goal, "text")) })
    }

    fn run_changed(&mut self, run: &Value) {
        let id = text(run, "id").to_string();
        match text(run, "status") {
            status @ ("running" | "waiting") => {
                self.runs.insert(id, (text(run, "agent_name").to_string(), status == "waiting"));
            }
            _ => {
                self.runs.remove(&id);
            }
        }
    }
}

fn first_line(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default();
    match line.char_indices().nth(120) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line.to_string(),
    }
}

/// Runs for as long as the app does. `on_counts` gets `None` while the runtime can't be reached.
pub fn watch(on_counts: impl Fn(Option<Counts>) + Send + 'static, on_notice: impl Fn(Notice) + Send + 'static) {
    thread::spawn(move || {
        let mut known = HashSet::new();
        loop {
            let _ = follow(&mut known, &on_counts, &on_notice);
            on_counts(None);
            thread::sleep(RETRY);
        }
    });
}

fn follow(
    known: &mut HashSet<String>,
    on_counts: &impl Fn(Option<Counts>),
    on_notice: &impl Fn(Notice),
) -> std::io::Result<()> {
    let mut stream = UnixStream::connect(socket_path())?;
    // Subscribed first, so nothing falls between the two.
    stream.write_all(b"{\"id\":1,\"method\":\"subscribe\",\"params\":{}}\n{\"id\":2,\"method\":\"status\",\"params\":{}}\n")?;
    let mut board = Board { open: std::mem::take(known), ..Board::default() };
    let mut shown = None;
    for line in BufReader::new(stream).lines() {
        let Ok(line) = line else { break };
        let notice = board.read(&line);
        let counts = Some(board.counts());
        if counts != shown {
            on_counts(counts);
            shown = counts;
        }
        if let Some(notice) = notice {
            on_notice(notice);
        }
    }
    *known = board.open; // A dropped connection must not announce the same questions again.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(id: &str, status: &str) -> String {
        format!(r#"{{"event":{{"event":{{"type":"run_changed","run":{{"id":"{id}","agent_name":"Ada","status":"{status}","instruction":"Fix it\nnow"}}}}}}}}"#)
    }

    fn approval(id: &str, status: &str) -> String {
        format!(r#"{{"event":{{"event":{{"type":"approval_changed","approval":{{"id":"{id}","run_id":"r1","tool":"Bash","detail":"rm -rf /","status":"{status}"}}}}}}}}"#)
    }

    #[test]
    fn announces_a_question_once_and_never_shows_the_command() {
        let mut board = Board::default();
        assert_eq!(board.read(&run("r1", "running")), None);
        let notice = board.read(&approval("a1", "pending")).unwrap();
        assert_eq!(notice, Notice { title: "Ada needs you".into(), body: "Asks to use Bash.".into() });
        assert_eq!(board.read(&approval("a1", "pending")), None);
        board.read(&run("r1", "waiting"));
        assert_eq!(board.counts(), Counts { working: 0, waiting: 1 });
        assert_eq!(board.read(&approval("a1", "allowed")), None);
        assert!(board.open.is_empty());
    }

    #[test]
    fn announces_the_end_but_not_a_stop() {
        let mut board = Board::default();
        board.read(&run("r1", "running"));
        assert_eq!(board.counts(), Counts { working: 1, waiting: 0 });
        assert_eq!(board.read(&run("r1", "stopped")), None);
        assert_eq!(board.counts(), Counts::default());
        let notice = board.read(&run("r2", "done")).unwrap();
        assert_eq!(notice, Notice { title: "Ada is done".into(), body: "Fix it".into() });
        assert_eq!(board.read(&run("r4", "interrupted")).unwrap().title, "Ada was interrupted");
        let unanswered = run("r5", "stopped").replace("\"instruction\"", "\"result\":\"Stopped: a question was not answered for 12 hours.\",\"instruction\"");
        assert_eq!(board.read(&unanswered).unwrap().title, "Ada was stopped, a question was not answered");
        assert_eq!(board.read(&run("r3", "failed")).unwrap().title, "Ada could not finish");
    }

    #[test]
    fn announces_a_goal_when_it_starts_to_wait_and_not_each_step() {
        let goal = |status: &str, note: &str| format!(r#"{{"goal":{{"id":"g","text":"Better shop","status":"{status}","note":"{note}","tasks":[{{}}]}}}}"#);
        let mut board = Board::default();
        assert_eq!(board.read(&goal("planning", "")), None);
        let notice = board.read(&goal("proposed", "")).unwrap();
        assert_eq!(notice, Notice { title: "A plan is ready for you".into(), body: "Better shop".into() });
        assert_eq!(board.read(&goal("proposed", "")), None);
        assert_eq!(board.read(&run("r1", "done").replace("\"instruction\"", "\"goal_id\":\"g\",\"instruction\"")), None);
        assert_eq!(board.read(&goal("paused", "Paused by you.")), None);
        board.read(&goal("running", ""));
        assert_eq!(board.read(&goal("paused", "T1 did not finish")).unwrap().title, "A goal needs you");
        assert_eq!(board.read(&goal("review", "")).unwrap().title, "A goal is ready for your review");
    }

    #[test]
    fn sums_up_questions_that_were_already_open() {
        let line = r#"{"id":2,"result":{"active":[{"id":"r1","agent_name":"Ada","status":"waiting"}],"approvals":[{"id":"a1"},{"id":"a2"}]}}"#;
        let mut board = Board::default();
        assert_eq!(board.read(line).unwrap().body, "2 open questions.");
        assert_eq!(board.read(line), None); // After a reconnect.
        assert_eq!(board.counts(), Counts { working: 0, waiting: 1 });
    }

    #[test]
    fn ignores_what_it_does_not_understand_and_cuts_long_text() {
        let mut board = Board::default();
        for line in ["", "x", "{}", r#"{"id":1,"result":true}"#, r#"{"event":{"event":{"type":"new"}}}"#] {
            assert_eq!(board.read(line), None);
        }
        assert_eq!(first_line(&"é".repeat(200)).chars().count(), 121);
    }
}
