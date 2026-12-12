# Tenvo MCP server (`godesk-mcp`)

Give an AI agent — Claude, Cursor, Cline, or any [MCP](https://modelcontextprotocol.io)
client — secure, cross-platform control of your **machine fleet** through
Tenvo's relay. Any OS, behind any NAT, under live human supervision.

The agent is the brain. Tenvo is the body: secure hands and eyes on every
machine you manage. Every tool addresses a `device`, so this is fleet control —
not one box. Read-only by default; every mutating call waits for your approval
in the Tenvo client, and you watch it happen on a real remote desktop.

```bash
npx godesk-mcp        # that's the whole install
```

Tenvo is a cloud remote-access service with an AI operator built in: [tenvoai.com/ai](https://tenvoai.com/ai). Get the desktop client at [tenvoai.com](https://tenvoai.com/).

---

## Quickstart (3 steps)

**1 — Turn on the broker in Tenvo.**
Open the desktop client → **Settings → AI Control** → enable the broker and copy
the **pairing token**. The broker runs locally inside the client; it holds your
logged-in session, opens an encrypted relay tunnel to each target, and enforces
approval + audit. `godesk-mcp` never sees your relay credentials or any
plaintext beyond what you approve.

**2 — Add the server to your MCP client.** Paste this into the config file (paths
below), filling in the token:

```json
{
  "mcpServers": {
    "godesk": {
      "command": "npx",
      "args": ["-y", "godesk-mcp"],
      "env": {
        "GODESK_BROKER_URL": "http://127.0.0.1:7700",
        "GODESK_BROKER_TOKEN": "paste-the-pairing-token-here"
      }
    }
  }
}
```

| Client | Config file |
|--------|-------------|
| Claude Desktop (macOS) | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Claude Desktop (Windows) | `%APPDATA%\Claude\claude_desktop_config.json` |
| Claude Desktop (Linux) | `~/.config/Claude/claude_desktop_config.json` |
| Cursor | `~/.cursor/mcp.json` (or **Settings → MCP → Add**) |
| Cline (VS Code) | the extension's MCP settings JSON |

**3 — Restart the client and ask.** A fresh chat now has the `gd_*` tools. Start
with:

> *List my devices.*

If you see your fleet, you're wired up. Now try the prompts below.

---

## Try it — example prompts

The model picks the right tool; you talk in plain language.

- *Which of my machines are online right now?*
- *On `staging-01`, show the top processes by memory and the system info.*
- *Take a screenshot of `mom-pc` so I can see what's on screen.*
- *Read `~/.config/nginx/nginx.conf` on `web-1` and explain what it does.*
- *On all three staging boxes, upgrade nginx and restart it.* — the agent plans
  the steps; each `gd_run_command` raises an Allow / Always / Deny prompt in
  Tenvo, and you approve as it goes.
- *Something's wrong with `build-runner`. Pull `gd_get_system_info`, the process
  list, and a screenshot, then tell me what to do.*

Read-only requests run silently. Anything that changes a machine stops at a
human approval — you stay in the loop on a live desktop and can grab the wheel
instantly.

---

## Tools

All tools take a `device` id from `gd_list_devices`; omit it only if your fleet
has exactly one device.

**Read-only (never prompts):**

| Tool | What it does |
|------|--------------|
| `gd_list_devices` | List the fleet and which machines are reachable |
| `gd_get_system_info` | OS, hostname, CPU cores, memory, uptime |
| `gd_list_processes` | Top processes by memory |
| `gd_list_dir` | List a directory |
| `gd_read_file` | Read a text file (size-capped) |
| `gd_screenshot` | Capture the screen as an image the agent can see |
| `gd_ui_tree` | List visible windows (title, app, position) |

**Mutating (each call needs your approval in the Tenvo client):**

| Tool | What it does |
|------|--------------|
| `gd_run_command` | Run a shell command (destructive-pattern denylist applies) |
| `gd_write_file` | Write a text file |
| `gd_kill_process` | Kill a process by pid |

---

## Safety model

- **Read-only by default.** Mutating tools require the target's agent to allow
  exec *and* the operator to approve the specific call in the Tenvo client.
- **Human-in-the-loop.** Every mutating call raises an Allow / Always / Deny
  prompt. Because it's a remote *desktop*, you watch the agent work live.
- **Denylist backstop.** Destructive commands (`rm -rf /`, `mkfs`, `format c:`,
  `shutdown`, …) are refused even when exec is enabled.
- **Full audit.** Every tool call is logged: device, tool, args, decision,
  result.
- **Least exposure.** The broker keeps your relay credentials and session inside
  the Tenvo client. `godesk-mcp` only ever speaks to the local broker.

---

## Verify it works

Without an MCP client, smoke-test the server straight from a shell. It speaks
JSON-RPC over stdio; this lists the tools:

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | GODESK_BROKER_URL=http://127.0.0.1:7700 GODESK_BROKER_TOKEN=$TOKEN npx -y godesk-mcp
```

You should get a JSON response listing the ten `gd_*` tools. If it hangs with no
output, the process started fine and is waiting for more stdio — that's normal;
Ctrl-C out.

---

## Troubleshooting

| Symptom | Cause → fix |
|---------|-------------|
| Tools don't appear in the client | Config not picked up — fully **quit and reopen** the client (not just a new chat). Validate the JSON (no trailing commas). |
| `gd_list_devices` returns nothing | Broker not enabled, or wrong token. Re-copy it from **Settings → AI Control**. Confirm `GODESK_BROKER_URL` matches the port shown there (default `7700`). |
| A device shows offline | The target Tenvo client isn't running / not signed in, or its agent isn't enabled. Open it and check **AI Control** on that machine too. |
| Mutating tool "denied" without a prompt | The target hasn't allowed exec, or the command hit the denylist. Enable exec on the target's **AI Control**; rephrase non-destructive commands. |
| `npx` can't find the package | Needs Node 18+. Try `npm i -g godesk-mcp` then set `"command": "godesk-mcp"` (drop the `npx` args). |
| Want verbose logs | Run the server by hand in a terminal (same env vars) and watch stderr; the client swallows it. |

---

## Connection modes

`godesk-mcp` resolves its fleet in this order:

1. **Broker (production)** — set `GODESK_BROKER_URL` (+ `GODESK_BROKER_TOKEN`).
   The broker lives in the Tenvo client, proxies every call over the relay, and
   enforces approval + audit. This is what the Quickstart sets up.
2. **Multi-device dev** — set `GODESK_DEVICES` to a JSON array of agents you
   address directly (no broker, no approval UI — local testing only):
   ```bash
   GODESK_DEVICES='[{"id":"a","name":"laptop","url":"http://127.0.0.1:8765","token":"t1"},
                    {"id":"b","name":"server","url":"http://10.0.0.5:8765","token":"t2"}]' \
     npx godesk-mcp
   ```
3. **Single-device dev** — point straight at one `godesk-agentd`:
   ```bash
   GODESK_AGENTD_URL=http://127.0.0.1:8765 GODESK_AGENTD_TOKEN=SECRET npx godesk-mcp
   ```

Modes 2 and 3 skip the broker's approval + audit — use them only for local
development against agents you control.

---

## How it fits together

```
  Claude / Cursor / Cline             your machine                 a target in your fleet
  ┌────────────────────┐   stdio   ┌──────────────┐   relay tunnel  ┌──────────────────┐
  │  MCP client (LLM)  │ ────────▶ │  godesk-mcp  │ ──────────────▶ │  Tenvo + agentd │
  └────────────────────┘  gd_*     └──────┬───────┘   (encrypted)   └──────────────────┘
                                          │ http (localhost)
                                   ┌──────▼───────┐
                                   │ Tenvo broker│  holds session · approval · audit
                                   │ (in the app) │
                                   └──────────────┘
```

The LLM calls a `gd_*` tool → `godesk-mcp` forwards it to the local broker → the
broker tunnels it over Tenvo's encrypted relay to `godesk-agentd` on the target
→ the result flows back. Mutating calls pause at the broker for your approval.


## Links

- Product: https://tenvoai.com/ai
- Download the client: https://tenvoai.com/
- npm: https://www.npmjs.com/package/godesk-mcp

## License

AGPL-3.0 - see [LICENSE](LICENSE).
