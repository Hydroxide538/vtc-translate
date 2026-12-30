# vtc-llama

A ~200-line, dependency-free Rust runner that starts [llama.cpp](https://github.com/ggml-org/llama.cpp) with the
flags the Hy-MT3 translation models need, downloads our fine-tune from Hugging Face on first run, waits until the
server answers and prints the two values the extension wants.

```powershell
vtc-llama serve                          # default: Mdavis99/Hy-MT3-1.8B-UK:Q4_K_M on port 8077
vtc-llama serve --ngl 0                  # CPU only
vtc-llama serve --port 8091              # 8077 taken
vtc-llama serve --model C:\models\x.gguf # your own GGUF
vtc-llama test                           # one sentence through the running server
vtc-llama --help
```

It looks for `llama-server.exe` in this order: `--llama-dir`, `VTC_LLAMA_DIR`, the current folder and `llama.cpp/`
next to the exe, `%LOCALAPPDATA%\VTC Translate\llama.cpp`, `%ProgramFiles%\llama.cpp`, then `PATH`.

## Build

```powershell
cargo build --release        # target\release\vtc-llama.exe, ~1.2 MB, no crates to download
```

On Windows the GNU toolchain works without Visual Studio:

```powershell
cargo +stable-x86_64-pc-windows-gnu build --release
```

The binary only links against system DLLs, so it can be shipped as-is.
