//! vtc-llama — local llama.cpp runner for VTC Translate.
//!
//! Finds `llama-server.exe`, starts it with the right flags for the Hy-MT3
//! translation model (downloading the GGUF from Hugging Face on first run:
//! `-hf Mdavis99/Hy-MT3-1.8B-UK:Q4_K_M`), waits until the server answers
//! `/health`, then prints the endpoint + model name to paste into the
//! extension's setup wizard.
//!
//!     vtc-llama serve                 # start the server (default command)
//!     vtc-llama test                  # send one sentence through it
//!     vtc-llama --model C:\x\m.gguf serve
//!
//! No third-party crates: builds with the GNU toolchain and needs no network
//! at build time.

use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

const DEFAULT_MODEL: &str = "Mdavis99/Hy-MT3-1.8B-UK:Q4_K_M";
const DEFAULT_ALIAS: &str = "hy-mt3-uk";
// 8080 (dashboards, Vaultwarden), 8090 (Hermes' STT server) and 11434 (Ollama) are commonly
// taken on Windows, so the runner picks 8077 unless you pass --port.
const DEFAULT_PORT: u16 = 8077;

const PROMPT: &str = "Translate the following text into {target}. Note that you should **only output the translated \
result without any additional explanation**:\n\n{text}";

struct Opts {
    model: String,
    port: u16,
    ctx: u32,
    slots: u32,
    ngl: String,
    alias: String,
    llama_dir: Option<PathBuf>,
    extra: Vec<String>,
    no_wait: bool,
    print_endpoint: bool,
    target: String,
    text: String,
}

impl Default for Opts {
    fn default() -> Self {
        Opts {
            model: DEFAULT_MODEL.to_string(),
            port: DEFAULT_PORT,
            ctx: 8192,
            slots: 2,
            ngl: "all".to_string(),
            alias: DEFAULT_ALIAS.to_string(),
            llama_dir: None,
            extra: Vec::new(),
            no_wait: false,
            print_endpoint: false,
            target: "Ukrainian".to_string(),
            text: "I will send it tomorrow morning.".to_string(),
        }
    }
}

fn usage() -> &'static str {
    "vtc-llama — local llama.cpp runner for VTC Translate

USAGE:
    vtc-llama [serve] [options]     start llama-server (default command)
    vtc-llama test  [options]       send one sentence through a running server

OPTIONS:
    --model <repo[:quant] | file>   Hugging Face repo or local .gguf
                                    (default: Mdavis99/Hy-MT3-1.8B-UK:Q4_K_M)
    --port <n>                      port on 127.0.0.1 (default: 8077)
    --ctx <n>                       context size (default: 8192)
    --slots <n>                     parallel slots (default: 2)
    --ngl <all|0|n>                 GPU layers (default: all, use 0 for CPU only)
    --alias <name>                  model name reported by the server (default: hy-mt3-uk)
    --llama-dir <dir>               folder holding llama-server.exe
    --print-endpoint                print the endpoint and exit (for scripts)
    --no-wait                       do not wait for /health
    --text <s> / --target <lang>    sentence used by `test`
    --extra <arg>                   append an argument to llama-server (repeatable)
    -h, --help                      this text

ENVIRONMENT:
    VTC_LLAMA_DIR     same as --llama-dir
    VTC_MODEL         same as --model"
}

fn parse_args() -> Result<(String, Opts), String> {
    let mut o = Opts::default();
    if let Ok(m) = env::var("VTC_MODEL") {
        if !m.trim().is_empty() {
            o.model = m;
        }
    }
    let mut cmd = String::from("serve");
    let mut args = env::args().skip(1).peekable();
    let mut have_cmd = false;
    while let Some(a) = args.next() {
        let mut take = |name: &str| -> Result<String, String> {
            args.next().ok_or_else(|| format!("{name} needs a value"))
        };
        match a.as_str() {
            "serve" | "run" | "start" if !have_cmd => {
                cmd = "serve".into();
                have_cmd = true;
            }
            "test" | "check" if !have_cmd => {
                cmd = "test".into();
                have_cmd = true;
            }
            "-h" | "--help" | "help" => {
                println!("{}", usage());
                std::process::exit(0);
            }
            "--model" => o.model = take("--model")?,
            "--port" => {
                o.port = take("--port")?
                    .parse()
                    .map_err(|_| "--port must be a number".to_string())?
            }
            "--ctx" => {
                o.ctx = take("--ctx")?
                    .parse()
                    .map_err(|_| "--ctx must be a number".to_string())?
            }
            "--slots" => {
                o.slots = take("--slots")?
                    .parse()
                    .map_err(|_| "--slots must be a number".to_string())?
            }
            "--ngl" => o.ngl = take("--ngl")?,
            "--alias" => o.alias = take("--alias")?,
            "--llama-dir" => o.llama_dir = Some(PathBuf::from(take("--llama-dir")?)),
            "--text" => o.text = take("--text")?,
            "--target" => o.target = take("--target")?,
            "--extra" => o.extra.push(take("--extra")?),
            "--print-endpoint" => o.print_endpoint = true,
            "--no-wait" => o.no_wait = true,
            other if other.starts_with('-') => return Err(format!("unknown option: {other}")),
            other => return Err(format!("unknown command: {other}")),
        }
    }
    if let Ok(d) = env::var("VTC_LLAMA_DIR") {
        if o.llama_dir.is_none() && !d.trim().is_empty() {
            o.llama_dir = Some(PathBuf::from(d));
        }
    }
    Ok((cmd, o))
}

fn exe_name() -> &'static str {
    if cfg!(windows) {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

/// Newest `llama-server` inside `dir` or one of its immediate subdirectories
/// (the official Windows zips unpack into `llama-bNNNNN/`).
fn scan_dir(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join(exe_name());
    if direct.is_file() {
        return Some(direct);
    }
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    let entries = fs::read_dir(dir).ok()?;
    for e in entries.flatten() {
        if !e.path().is_dir() {
            continue;
        }
        let cand = e.path().join(exe_name());
        if !cand.is_file() {
            continue;
        }
        let stamp = e
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        if best.as_ref().map_or(true, |(t, _)| stamp > *t) {
            best = Some((stamp, cand));
        }
    }
    best.map(|(_, p)| p)
}

fn find_llama_server(explicit: Option<&Path>) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(d) = explicit {
        roots.push(d.to_path_buf());
    }
    if let Ok(cwd) = env::current_dir() {
        roots.push(cwd.join("llama.cpp"));
        roots.push(cwd.clone());
        if let Some(parent) = cwd.parent() {
            roots.push(parent.join("llama.cpp"));
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            roots.push(dir.to_path_buf());
            roots.push(dir.join("llama.cpp"));
            if let Some(parent) = dir.parent() {
                roots.push(parent.join("llama.cpp"));
                roots.push(parent.to_path_buf());
            }
        }
    }
    if let Ok(local) = env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local).join("VTC Translate").join("llama.cpp");
        roots.push(base.clone());
        roots.push(base.parent().unwrap_or(&base).to_path_buf());
    }
    if let Ok(pf) = env::var("ProgramFiles") {
        roots.push(PathBuf::from(pf).join("llama.cpp"));
    }
    for r in &roots {
        if let Some(found) = scan_dir(r) {
            return Some(found);
        }
    }
    if let Ok(path) = env::var("PATH") {
        for dir in env::split_paths(&path) {
            let cand = dir.join(exe_name());
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn http_request(port: u16, method: &str, path: &str, body: Option<&str>, timeout: Duration) -> Option<String> {
    let addr = format!("127.0.0.1:{port}");
    let mut stream = TcpStream::connect_timeout(&addr.parse().ok()?, timeout).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(120))).ok()?;
    let body = body.unwrap_or("");
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf).to_string();
    let (head, payload) = match text.find("\r\n\r\n") {
        Some(i) => (&text[..i], &text[i + 4..]),
        None => (&text[..], ""),
    };
    let ok = head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200");
    // chunked responses are reassembled naively; good enough for a health probe
    Some(if ok { payload.to_string() } else { String::new() })
}

fn wait_for_health(port: u16, budget: Duration) -> bool {
    let start = Instant::now();
    let mut printed = false;
    while start.elapsed() < budget {
        if let Some(_body) = http_request(port, "GET", "/health", None, Duration::from_secs(2)) {
            return true;
        }
        if !printed {
            print!("  waiting for the server");
            let _ = std::io::stdout().flush();
            printed = true;
        }
        print!(".");
        let _ = std::io::stdout().flush();
        sleep(Duration::from_millis(750));
    }
    if printed {
        println!();
    }
    false
}

fn banner(port: u16, alias: &str) {
    let line = "=".repeat(64);
    println!("\n{line}");
    println!("  VTC Translate — local translation server is ready");
    println!("{line}");
    println!("  Endpoint : http://127.0.0.1:{port}/v1");
    println!("  Model    : {alias}");
    println!("  Paste both values into Settings > Quick setup > llama.cpp, then press Test.");
    println!("  Keep this window open while you translate. Press Ctrl+C to stop.\n");
}

fn stop_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn serve(o: &Opts) -> Result<(), String> {
    if o.print_endpoint {
        println!("http://127.0.0.1:{}/v1", o.port);
        println!("{}", o.alias);
        return Ok(());
    }
    let server = find_llama_server(o.llama_dir.as_deref()).ok_or_else(|| {
        format!(
            "could not find {}. Download the Windows build from https://github.com/ggml-org/llama.cpp/releases \
(unzip it under %LOCALAPPDATA%\\VTC Translate\\llama.cpp) or pass --llama-dir.",
            exe_name()
        )
    })?;
    let model_is_hf = !o.model.to_lowercase().ends_with(".gguf") && !Path::new(&o.model).exists();

    let mut cmd = Command::new(&server);
    if model_is_hf {
        cmd.args(["-hf", &o.model]);
    } else {
        cmd.args(["-m", &o.model]);
    }
    cmd.args(["--alias", &o.alias])
        .args(["--host", "127.0.0.1"])
        .args(["--port", &o.port.to_string()])
        .args(["-c", &o.ctx.to_string()])
        .args(["-np", &o.slots.to_string()])
        .args(["-ngl", &o.ngl])
        .args(["-fa", "on"])
        .arg("--jinja");
    for e in &o.extra {
        cmd.arg(e);
    }
    cmd.stdin(Stdio::null());

    println!("  llama-server : {}", server.display());
    if model_is_hf {
        println!("  model        : {} (Hugging Face; first run downloads ~1.2 GB)", o.model);
    } else {
        println!("  model        : {}", o.model);
    }
    println!("  gpu layers   : {}", o.ngl);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to start {}: {e}", server.display()))?;
    if !o.no_wait {
        if wait_for_health(o.port, Duration::from_secs(900)) {
            banner(o.port, &o.alias);
        } else {
            let _ = child.kill();
            return Err("server did not become healthy in 15 minutes".to_string());
        }
    }
    let status = child.wait().map_err(|e| format!("server exited: {e}"))?;
    println!("llama-server exited with {status}");
    Ok(())
}

/// Pull the `content` field out of an OpenAI-style JSON reply without a JSON
/// parser (the reply shape is fixed and `content` is the only string we need).
fn extract_content(json: &str) -> Option<String> {
    let key = "\"content\":\"";
    let start = json.find(key)? + key.len();
    let bytes: Vec<char> = json[start..].chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            '"' => return Some(out.trim().to_string()),
            '\\' => {
                i += 1;
                match bytes.get(i) {
                    Some('n') => out.push('\n'),
                    Some('t') => out.push('\t'),
                    Some('r') => out.push('\r'),
                    Some('u') => {
                        let hex: String = bytes.get(i + 1..i + 5)?.iter().collect();
                        if let Ok(cp) = u32::from_str_radix(&hex, 16) {
                            if let Some(c) = char::from_u32(cp) {
                                out.push(c);
                            }
                        }
                        i += 4;
                    }
                    Some(c) => out.push(*c),
                    None => break,
                }
            }
            c => out.push(c),
        }
        i += 1;
    }
    None
}

fn test(o: &Opts) -> Result<(), String> {
    let prompt = PROMPT
        .replace("{target}", &o.target)
        .replace("{text}", &o.text)
        .replace('\n', "\\n");
    let body = format!(
        "{{\"model\":\"{}\",\"messages\":[{{\"role\":\"user\",\"content\":\"{}\"}}],\
\"temperature\":0.7,\"top_p\":0.6,\"top_k\":20,\"repetition_penalty\":1.05,\"max_tokens\":256,\"stream\":false}}",
        o.alias, prompt
    );
    let started = Instant::now();
    let resp = http_request(
        o.port,
        "POST",
        "/v1/chat/completions",
        Some(&body),
        Duration::from_secs(10),
    )
    .ok_or_else(|| format!("no answer from http://127.0.0.1:{}/v1 — is `vtc-llama serve` running?", o.port))?;
    let ms = started.elapsed().as_millis();
    match extract_content(&resp) {
        Some(text) if !text.is_empty() => {
            println!("source  : {}", o.text);
            println!("target  : {}", o.target);
            println!("translation ({ms} ms): {text}");
            Ok(())
        }
        _ => Err(format!("unexpected reply: {}", &resp[..resp.len().min(300)])),
    }
}

fn main() {
    let (cmd, opts) = match parse_args() {
        Ok(v) => v,
        Err(e) => {
            eprintln!("vtc-llama: {e}\n\n{}", usage());
            std::process::exit(2);
        }
    };
    let result = match cmd.as_str() {
        "test" => test(&opts),
        _ => serve(&opts),
    };
    if let Err(e) = result {
        eprintln!("vtc-llama: {e}");
        std::process::exit(1);
    }
    let _ = stop_child as fn(&mut Child); // keep the helper referenced on all platforms
}
