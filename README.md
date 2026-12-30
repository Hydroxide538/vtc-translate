# VTC Translate

A browser extension that translates **what you select**, **whole pages**, and **what you type in a chat box** — using a model that runs on *your* computer. No account, no subscription, no text leaving your machine unless you point it somewhere else.

It works in Chrome, Edge, Brave and Perplexity Comet.

![The setup wizard](docs/assets/setup.png)

**It translates as you type.** Open the floating panel, type in your language, and the translation is written straight into the chat box on the page. Press Enter and it sends — or press the page's own send button. There is no "Translate" button to forget to click.

![The floating panel](docs/assets/panel.png)

---

## Before you start: it needs a translation model

The extension is only a front end. **It does not include a model and it cannot translate on its own.** You point it
at a model server you run (or one you have access to). Easiest first:

| Provider | What it is | Get it |
|---|---|---|
| **llama.cpp + `vtc-llama`** (recommended) | The `vtc-llama` runner in [`runner/`](runner) starts llama.cpp and downloads our model for you | this repo, below |
| **Ollama** (also easy) | One installer, one command per model, runs on CPU or GPU | <https://ollama.com/download> |
| **LM Studio** | Point-and-click desktop app with a built-in server | <https://lmstudio.ai> |
| **vLLM** | You already run it | <https://docs.vllm.ai> |
| **Any OpenAI-compatible API** | A URL, a model name, an optional key | — |

### Which model?

**Use our own fine-tune.** It is a 1.8B English↔Ukrainian translation model (1.2 GB) that runs on any laptop GPU
and on CPU — it is what this project is tuned for, and it is the model behind the numbers in the panel.

```powershell
vtc-llama serve      # downloads Mdavis99/Hy-MT3-1.8B-UK:Q4_K_M on first run, then serves it
```

That prints the two values the extension wants: endpoint `http://127.0.0.1:8077/v1`, model `hy-mt3-uk`.
Model card, benchmarks and other formats: [Mdavis99/Hy-MT3-1.8B-UK](https://huggingface.co/Mdavis99/Hy-MT3-1.8B-UK).

Prefer a general-purpose model instead? Translation is an easy job for a small model, so start small and go up only
if the quality bothers you.

| Your computer | Start with | Pull it with |
|---|---|---|
| Our fine-tune (any hardware, EN↔UK) | `Hy-MT3-1.8B-UK` | `vtc-llama serve` |
| 8 GB RAM, no GPU | `qwen2.5:3b-instruct` | `ollama pull qwen2.5:3b-instruct` |
| 16 GB RAM **or** 6–8 GB VRAM | `qwen2.5:7b-instruct` | `ollama pull qwen2.5:7b-instruct` |
| 12–16 GB VRAM | `gemma3:12b` | `ollama pull gemma3:12b` |
| 24 GB VRAM | `gemma3:27b` | `ollama pull gemma3:27b` |

The setup wizard checks your RAM and GPU and recommends one of these for you — you can always type a different model name.

---

## Install

### One command (recommended)

Open **PowerShell** (Start menu → type `powershell`) and paste this single line:

```powershell
irm https://raw.githubusercontent.com/Hydroxide538/vtc-translate/main/install.ps1 | iex
```

It downloads the extension, puts it in `%LOCALAPPDATA%\VTC Translate`, installs the `vtc-llama` runner and a llama.cpp
build that matches your hardware (CUDA when an NVIDIA GPU is present, CPU otherwise), and creates a
**VTC Translate Server** shortcut that starts the model. It then opens your browser's extensions page and copies the
extension folder to your clipboard. Then:

1. Turn on **Developer mode** (top-right of the extensions page).
2. Click **Load unpacked**, paste the path (`Ctrl+V`), press Enter.
3. Double-click **VTC Translate Server** on the desktop (first run downloads the 1.2 GB model), then click the
   **VTC Translate** toolbar icon — the setup page opens by itself and finishes in three clicks.

If Windows blocks the command, run it with `powershell -ExecutionPolicy Bypass -Command "irm ... | iex"`, or use the next option.

### Double-click install

Download the repo (**Code → Download ZIP**), unzip it, and double-click **`install.cmd`**. Same wizard, no typing.

### Manual (three clicks, no script)

Download the repo, then in `chrome://extensions` (or `edge://extensions`, `comet://extensions`): **Developer mode → Load unpacked →** pick the unzipped folder. Then click the toolbar icon and follow the setup page.

---

## Running the model with llama.cpp

The runner is a ~200-line, dependency-free Rust program in [`runner/`](runner) (`vtc-llama.exe`). It finds
`llama-server.exe`, starts it with the flags the Hy-MT3 family needs, waits for the server to be ready and prints the
endpoint to paste into the extension.

```powershell
vtc-llama serve                     # default: our model, port 8077, all layers on the GPU
vtc-llama serve --ngl 0             # no GPU? CPU only
vtc-llama serve --model C:\models\whatever.gguf
vtc-llama serve --port 8091         # if 8077 is taken
vtc-llama test                      # send one sentence through the running server
vtc-llama --help
```

Prefer to drive llama.cpp yourself? The equivalent command is:

```powershell
llama-server.exe -hf Mdavis99/Hy-MT3-1.8B-UK:Q4_K_M --alias hy-mt3-uk --jinja -c 8192 -np 2 -ngl all --port 8077
```

`-hf owner/repo:quant` makes llama.cpp download the GGUF from Hugging Face on first run, so there is no manual file to
fetch. Any recent llama.cpp build works; Windows zips are at
<https://github.com/ggml-org/llama.cpp/releases>.

Build the runner yourself (Rust, no crates to fetch):

```powershell
cd runner
cargo build --release      # runner\target\release\vtc-llama.exe
```

---

## Using it

| Action | How |
|---|---|
| Translate a selection | Select text → the bubble appears → **Alt+T** also works. The result box always opens fully on screen, above or beside the text, and its buttons are always reachable |
| Keep a translation on top | **⧉** in the result box opens it in a small always-on-top window that stays above every other app while you type elsewhere |
| Translate a whole page | **Alt+P**, or the **Page** button in the panel; **Restore** puts the original back |
| Translate while you type | Click the toolbar icon, then the **↗** button to float the panel; it stays on top of other windows |
| Write into a chat box | Click **Link** in the panel to attach it to the page's message box, tick **auto-push**, then type |
| Change target language | Settings → **Translate into** (default: English; `Auto` means Cyrillic → English, otherwise Ukrainian) |

The panel translates after you stop typing for about 0.7 s. Nothing is sent before that.

---

## Providers and settings

Click the toolbar icon → **⚙** (or right-click the icon → Options).

- **Quick setup** — pick a preset, edit the URL / model / key, press **Test**, press **Save & finish**.
- **Servers** — every backend is a card: URL, model, key, sampling, prompt template, timeout, **Test**, **Delete**. Add as many as you like; the dropdown picks the active one.
- The URL must be the OpenAI-compatible base, usually ending in **`/v1`** — e.g. `http://127.0.0.1:8077/v1`.
- **API key** is optional for local servers and required by most hosted ones. `Hy-MT3` model names automatically get their own prompt template and sampling.

The wizard's first preset is the one this repo is built around: `http://127.0.0.1:8077/v1` with `hy-mt3-uk`, i.e. the
`vtc-llama` runner serving our fine-tune on your own machine. The other presets are one click away.

---

## Privacy

- **No key ships with this repo.** Every key is typed by the person using it and stored in that browser profile (`chrome.storage.local`) only.
- **No analytics, no telemetry, no remote code.** The extension talks to the one URL you configure.
- If you use a hosted provider, your text goes to *that* provider. With Ollama, nothing leaves your computer.

### If you want to host inference for other people (optional)

If you run a gateway for users but do not want to hand out your real API key (or pay for abuse), there is a 70-line Cloudflare Worker in [`hosting/`](hosting/cloudflare-worker.js). It keeps the key server-side, rate-limits per IP (default 20 requests/minute), pins the model and caps `max_tokens`, and optionally requires a shared access code. Deploy steps are in the file header; point users at `https://<worker>/v1` as a custom provider.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Cannot reach http://127.0.0.1:8077/v1` | The model server isn't running. Start **VTC Translate Server** (or run `vtc-llama serve`), wait for the "ready" banner, then press **Test** again. |
| `Cannot reach http://127.0.0.1:11434/v1` | Ollama isn't running. Start it (or run `ollama serve`), then press **Test** again. |
| `vtc-llama: could not find llama-server.exe` | Point it at your llama.cpp folder: `vtc-llama serve --llama-dir C:\path\to\llama.cpp`, or set `VTC_LLAMA_DIR`. |
| `HTTP 404` | The URL is missing `/v1`, or the model name is wrong — Settings → **Test** shows the models the server actually has. |
| Nothing happens when you select text | Reload the tab; the content script only loads on pages opened after install. Chrome's own pages (`chrome://…`) are off-limits. |
| Panel output looks wrong language | Settings → **Translate into**: pick a fixed language instead of `Auto`. |
| Updated the extension, old behaviour persists | `chrome://extensions` → **Reload** on the VTC Translate card (Comet caches the service worker — close all panel windows afterwards). |
| Slow first translation | The model is being loaded into memory. The second one is fast. |

---

## How it works

`background.js` is the service worker: it holds the backend list, builds the prompt, calls the provider and cleans the reply. `content.js` draws the selection bubble and does the page translation (`[data-vtc-tr]` markers make **Restore** exact). `popup.html/js` is the floating panel; it talks to the page through a message port named `vtc-page`, which is what makes it work in browsers that expose no tab ids. `Pin-Panel.ps1` (optional, Windows) keeps the panel window above other windows with `SetWindowPos`.

Permissions: `storage`, `contextMenus`, `scripting`, and host access to all sites so translation can be injected where you are reading.

---

## License

MIT — see [LICENSE](LICENSE).
