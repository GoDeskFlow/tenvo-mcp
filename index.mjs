#!/usr/bin/env node
// godesk-mcp — MCP server exposing a managed FLEET's structured control RPC as
// MCP tools for any AI agent (Claude / Cursor / any MCP client).
//
// Two transports, auto-selected:
//
// 1. BROKER mode (production) — set GODESK_BROKER_URL (+ GODESK_BROKER_TOKEN).
//    godesk-mcp talks ONLY to the local GoDesk client's broker. The broker is
//    the trust center: it resolves each device id, opens a relay TCP tunnel to
//    that device's agentd, enforces auth + per-call approval + audit, and
//    proxies every RPC. godesk-mcp stays thin and never sees agentd or the
//    tunnel directly. This preserves E2E (the broker runs on the operator's
//    own machine, same as the GoDesk client).
//
// 2. DIRECT mode (dev / self-host) — no broker. Resolve a device to an agentd
//    endpoint from a local registry and call it directly. Registry sources:
//      a. GODESK_DEVICES env  — JSON array [{id,name,url,token}]
//      b. ./devices.json      — same shape
//      c. single-device fallback — GODESK_AGENTD_URL + GODESK_AGENTD_TOKEN
//
// Tool surface is identical in both modes; only the transport differs.

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BROKER_URL = (process.env.GODESK_BROKER_URL || "").replace(/\/+$/, "");
const BROKER_TOKEN = process.env.GODESK_BROKER_TOKEN || "";
const BROKER_MODE = BROKER_URL.length > 0;

function loadDevices() {
  let list = null;
  if (process.env.GODESK_DEVICES) {
    try { list = JSON.parse(process.env.GODESK_DEVICES); } catch { /* ignore */ }
  }
  if (!list) {
    try { list = JSON.parse(readFileSync(new URL("./devices.json", import.meta.url))); } catch { /* ignore */ }
  }
  if (!list || !Array.isArray(list) || list.length === 0) {
    list = [{
      id: "local",
      name: "This machine",
      url: process.env.GODESK_AGENTD_URL || "http://127.0.0.1:8765",
      token: process.env.GODESK_AGENTD_TOKEN || "dev-token",
    }];
  }
  return new Map(list.map((d) => [d.id, d]));
}

const DEVICES = loadDevices();

function resolveDevice(id) {
  if (!id) {
    if (DEVICES.size === 1) return [...DEVICES.values()][0];
    throw new Error(`device id required — fleet has ${DEVICES.size} devices: ${[...DEVICES.keys()].join(", ")}`);
  }
  const d = DEVICES.get(id);
  if (!d) throw new Error(`unknown device: ${id} (known: ${[...DEVICES.keys()].join(", ")})`);
  return d;
}

async function callAgentd(deviceId, method, params = {}) {
  const dev = resolveDevice(deviceId);
  const res = await fetch(`${dev.url}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${dev.token}` },
    body: JSON.stringify({ method, params }),
  });
  if (!res.ok) throw new Error(`device ${dev.id}: agentd HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(`device ${dev.id}: ${data.error || "agentd error"}`);
  return data.result;
}

async function callBroker(deviceId, method, params = {}) {
  const res = await fetch(`${BROKER_URL}/v1/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${BROKER_TOKEN}` },
    body: JSON.stringify({ device: deviceId, method, params }),
  });
  if (res.status === 401) throw new Error("broker rejected token — re-pair godesk-mcp with the GoDesk client (AI Control settings)");
  if (!res.ok) throw new Error(`broker HTTP ${res.status}`);
  const data = await res.json();
  if (data.denied) throw new Error(data.error || `operator denied ${method} on device ${deviceId || "?"}`);
  if (data.needs_approval) throw new Error(`approval pending for ${method} — confirm in the GoDesk client, then retry`);
  if (!data.ok) throw new Error(data.error || "broker error");
  return data.result;
}

// Unified transport: broker proxy in production, direct agentd in dev.
function rpc(deviceId, method, params = {}) {
  return BROKER_MODE ? callBroker(deviceId, method, params) : callAgentd(deviceId, method, params);
}

async function listDevices() {
  if (BROKER_MODE) {
    const res = await fetch(`${BROKER_URL}/v1/devices`, { headers: { Authorization: `Bearer ${BROKER_TOKEN}` } });
    if (res.status === 401) throw new Error("broker rejected token — re-pair in the GoDesk client (AI Control settings)");
    if (!res.ok) throw new Error(`broker HTTP ${res.status}`);
    const data = await res.json();
    return { devices: data.devices || [] };
  }
  const out = [];
  for (const d of DEVICES.values()) {
    let online = false, agent = null;
    try { const r = await callAgentd(d.id, "ping"); online = true; agent = r.version; } catch { /* offline */ }
    out.push({ id: d.id, name: d.name || d.id, online, agent });
  }
  return { devices: out };
}

function tool(fn) {
  return async (args) => {
    try {
      const result = await fn(args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  };
}

const server = new McpServer({ name: "godesk-mcp", version: "0.2.0" });
const device = z.string().optional().describe("Target device id (from gd_list_devices). Omit only if the fleet has one device.");

server.tool(
  "gd_list_devices",
  "List the machines in the fleet and whether each is reachable.",
  {},
  tool(() => listDevices())
);

server.tool(
  "gd_get_system_info",
  "Get OS, hostname, CPU cores, memory and uptime of a device.",
  { device },
  tool(({ device }) => rpc(device, "get_system_info"))
);

// The agentd RPC orders by CPU by default (the desktop system monitor needs that), so
// this tool asks for memory order explicitly: the description below stays true.
// agentd returns as many rows as `limit` asks for (test-limit.mjs).
server.tool(
  "gd_list_processes",
  "List the top processes on a device by memory.",
  { device, limit: z.number().int().min(1).max(200).optional() },
  tool(({ device, limit }) => rpc(device, "list_processes", { limit, sort: "mem" }))
);

server.tool(
  "gd_list_dir",
  "List the contents of a directory on a device.",
  { device, path: z.string().describe("Absolute directory path") },
  tool(({ device, path }) => rpc(device, "list_dir", { path }))
);

server.tool(
  "gd_read_file",
  "Read a text file from a device (size-capped).",
  { device, path: z.string(), max_bytes: z.number().int().optional() },
  tool(({ device, path, max_bytes }) => rpc(device, "read_file", { path, max_bytes }))
);

server.tool(
  "gd_screenshot",
  "Capture the screen of a device as an image, so the agent can see what's on it.",
  { device },
  async ({ device }) => {
    try {
      const r = await rpc(device, "screenshot");
      return { content: [{ type: "image", data: r.base64, mimeType: "image/png" }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  }
);

server.tool(
  "gd_ui_tree",
  "List the visible windows on a device (title, app, position) — element targeting reference.",
  { device },
  tool(({ device }) => rpc(device, "ui_tree"))
);

server.tool(
  "gd_run_command",
  "Run a shell command on a device. Mutating — refused unless the device's agent allows exec (and a destructive-pattern denylist still applies); keep a human in the loop.",
  { device, command: z.string() },
  tool(({ device, command }) => rpc(device, "run_command", { command }))
);

server.tool(
  "gd_write_file",
  "Write a text file on a device. Mutating — gated by the agent's exec mode; keep a human in the loop.",
  { device, path: z.string(), content: z.string() },
  tool(({ device, path, content }) => rpc(device, "write_file", { path, content }))
);

server.tool(
  "gd_kill_process",
  "Kill a process by pid on a device. Mutating — gated by the agent's exec mode; keep a human in the loop.",
  { device, pid: z.number().int() },
  tool(({ device, pid }) => rpc(device, "kill_process", { pid }))
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(
  BROKER_MODE
    ? `godesk-mcp ready · broker mode · ${BROKER_URL}`
    : `godesk-mcp ready · direct mode · fleet: ${[...DEVICES.keys()].join(", ")}`
);
