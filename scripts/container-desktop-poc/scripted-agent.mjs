#!/usr/bin/env node
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";

// A deterministic ACP fixture, not a model: it executes only explicit desktop steps.
const sessions = new Map();
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

async function mcp(server, method, params, id) {
  const headers = Object.fromEntries(
    (server.headers ?? []).map(({ name, value }) => [name, value]),
  );
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      ...headers,
      ...(server.sessionId ? { "mcp-session-id": server.sessionId } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(45000),
  });
  if (response.headers.has("mcp-session-id"))
    server.sessionId = response.headers.get("mcp-session-id");
  const text = await response.text();
  if (!response.ok) throw new Error(`MCP ${method} returned HTTP ${response.status}`);
  const payload = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)))
        .find((event) => event.id === id)
    : JSON.parse(text);
  if (payload?.error || payload?.result?.isError)
    throw new Error(JSON.stringify(payload.error ?? payload.result));
  return payload.result;
}

async function handle({ method, params = {} }) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentInfo: { name: "t3-desktop-scripted-proof", version: "1" },
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
          promptCapabilities: { embeddedContext: true },
        },
        authMethods: [],
      };
    case "session/new":
    case "session/load": {
      const sessionId = params.sessionId ?? NodeCrypto.randomUUID();
      const attached = (params.mcpServers ?? []).find((entry) => entry.name === "t3-code");
      const bridgeEnv = Object.fromEntries(
        (attached?.env ?? []).map(({ name, value }) => [name, value]),
      );
      const server =
        attached?.type === "http"
          ? attached
          : bridgeEnv.T3_ACP_MCP_ENDPOINT
            ? {
                url: bridgeEnv.T3_ACP_MCP_ENDPOINT,
                headers: [{ name: "Authorization", value: bridgeEnv.T3_ACP_MCP_AUTHORIZATION }],
              }
            : undefined;
      sessions.set(sessionId, { server });
      return {
        ...(method === "session/new" ? { sessionId } : {}),
        models: {
          currentModelId: "desktop-proof",
          availableModels: [
            { modelId: "desktop-proof", name: "Scripted desktop proof (no model)" },
          ],
        },
      };
    }
    case "session/prompt": {
      const session = sessions.get(params.sessionId);
      if (!session?.server) throw new Error("T3 did not attach an HTTP t3-code MCP server.");
      const text = (params.prompt ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      const marker = "DESKTOP_POC_STEPS=";
      const index = text.lastIndexOf(marker);
      if (index < 0) throw new Error("Pass DESKTOP_POC_STEPS=<JSON array> in the prompt.");
      const line = text.slice(index + marker.length).split("\n")[0];
      const steps = JSON.parse(line);
      const receipts = [];
      await mcp(
        session.server,
        "initialize",
        {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "desktop-proof", version: "1" },
        },
        "initialize",
      );
      let failure;
      try {
        for (const [index, step] of steps.entries()) {
          if (typeof step.grantRef === "string" && Object.keys(step).length === 1) {
            const result = await mcp(
              session.server,
              "tools/call",
              { name: "desktop_private_fill", arguments: { grantRef: step.grantRef } },
              `step-${index}`,
            );
            receipts.push({ tool: "desktop_private_fill", result });
            continue;
          }
          if (
            typeof step.tool !== "string" ||
            !step.arguments ||
            typeof step.arguments !== "object"
          )
            throw new Error("Each step needs tool and arguments.");
          const result = await mcp(
            session.server,
            "tools/call",
            { name: "desktop_call", arguments: step },
            `step-${index}`,
          );
          receipts.push({ tool: step.tool, result });
        }
      } catch (error) {
        failure = error;
      }
      try {
        const status = await mcp(
          session.server,
          "tools/call",
          {
            name: "desktop_control",
            arguments: { action: "status" },
          },
          "control-status",
        );
        const state =
          status.structuredContent ??
          JSON.parse(status.content.find((part) => part.type === "text").text);
        if (state.owner === "agent" && state.canOperate) {
          await mcp(
            session.server,
            "tools/call",
            {
              name: "desktop_control",
              arguments: { action: "release" },
            },
            "control-release",
          );
        }
      } catch (error) {
        failure ??= error;
      }
      if (failure !== undefined) throw failure;
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: JSON.stringify({ kind: "real-desktop-receipts", receipts }),
            },
          },
        },
      });
      return { stopReason: "end_turn" };
    }
    case "session/set_mode":
    case "session/set_model":
    case "authenticate":
    case "session/close":
      return {};
    default:
      throw new Error(`Unsupported ACP method: ${method}`);
  }
}

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  handle(message).then(
    (result) => send({ id: message.id, result }),
    (error) => send({ id: message.id, error: { code: -32603, message: error.message } }),
  );
});
