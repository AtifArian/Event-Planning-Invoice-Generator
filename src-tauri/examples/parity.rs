//! The Rust side of tests/parity: one JSON command per line in, one answer per line out.
use planner::engine::Engine;
use serde_json::{Value, json};
use std::io::{BufRead, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::args().nth(1).ok_or("usage: parity <data folder>")?;
    let engine = Engine::open(dir.as_ref(), "parity")?;
    for line in std::io::stdin().lock().lines() {
        let command: Value = serde_json::from_str(&line?)?;
        let arg = &command["arg"];
        let answer = match command["ch"].as_str().unwrap_or_default() {
            "export:json" => engine.snapshot(),
            "import:json" => engine.import(&arg["data"], arg["mode"] == "overwrite"),
            channel => engine.call(channel, arg),
        };
        let answer = answer.map_or_else(|e| json!({ "ok": false, "error": e }), |d| json!({ "ok": true, "data": d }));
        writeln!(std::io::stdout(), "{answer}")?;
    }
    Ok(())
}
