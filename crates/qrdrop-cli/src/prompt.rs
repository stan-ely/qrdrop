//! Questions on stdout, answers from stdin, as `makePrompter` over readline.
//!
//! One thread reads stdin a line at a time for the life of the process and
//! hands each line over a channel. The SAS prompt has to read stdin whether
//! or not it is a terminal -- the interop suite answers it through a pipe --
//! and a blocking read on its own thread is the one form of that which
//! neither stalls the runtime nor needs stdin to be anything in particular.
//! The thread is never joined: the process exits with it parked on a read.
//!
//! **On a terminal, a line typed before a question is on screen answers
//! nothing.** The thread reads from process start, so every line typed while
//! "Waiting for the other device" stood there sat in the channel, and the
//! next question took the oldest of them. A `y` typed out of habit, or the
//! second line of a paste, confirmed the SAS -- the one check against a third
//! party holding the code -- before its symbols were drawn. Node's readline
//! never had this, because a line with no question pending goes nowhere. So
//! `ask` drains the channel first when stdin is a terminal, and keeps every
//! line when it is a pipe, where answering ahead is how a script answers.

use std::io::{BufRead, IsTerminal, Write};

use tokio::sync::{Mutex, mpsc};

pub struct Prompter {
    lines: Mutex<mpsc::UnboundedReceiver<String>>,
    interactive: bool,
}

impl Prompter {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        std::thread::spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Prompter::from_lines(rx, std::io::stdin().is_terminal())
    }

    fn from_lines(lines: mpsc::UnboundedReceiver<String>, interactive: bool) -> Self {
        Prompter {
            lines: Mutex::new(lines),
            interactive,
        }
    }

    /// Print `question` and wait for a line, trimmed. End of input is an
    /// empty answer.
    pub async fn ask(&self, question: &str) -> String {
        let mut lines = self.lines.lock().await;
        if self.interactive {
            while lines.try_recv().is_ok() {}
        }
        print!("{question}");
        let _ = std::io::stdout().flush();
        let line = lines.recv().await.unwrap_or_default();
        line.trim().to_owned()
    }

    /// `confirm`: only an explicit y or yes is a yes. An empty answer --
    /// just pressing enter -- is a no, because a safety confirmation that
    /// reads "I didn't type anything" as consent is not one.
    pub async fn confirm(&self, question: &str) -> bool {
        let answer = self.ask(&format!("{question} [y/N] ")).await;
        answer.eq_ignore_ascii_case("y") || answer.eq_ignore_ascii_case("yes")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn on_a_terminal_a_line_typed_before_the_question_does_not_answer_it() {
        let (tx, rx) = mpsc::unbounded_channel();
        let prompter = Prompter::from_lines(rx, true);
        tx.send("y".into()).unwrap();
        let asked = tokio::spawn(async move { prompter.confirm("Codes match?").await });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        tx.send("n".into()).unwrap();
        assert!(!asked.await.unwrap(), "the early y confirmed it");
    }

    #[tokio::test]
    async fn through_a_pipe_answers_given_ahead_are_kept() {
        let (tx, rx) = mpsc::unbounded_channel();
        let prompter = Prompter::from_lines(rx, false);
        tx.send("y".into()).unwrap();
        assert!(prompter.confirm("Codes match?").await);
    }
}
