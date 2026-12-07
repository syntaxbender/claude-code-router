import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createDefaultAppConfig } from "@ccr/core/config/default-config.ts";
import { ClaudeCodeRouterPlugin } from "@ccr/core/gateway/claude-code-router-plugin.ts";
import { GatewayRequestPipeline } from "@ccr/core/gateway/request/pipeline.ts";

test("compatibility gateway counts multipart image edits with API key limits and preserves the request", async (t) => {
  const calls = [];
  const coreEndpoint = await listen(t, createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ body: Buffer.concat(chunks), contentType: request.headers["content-type"] });
    response.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}');
  }));

  const config = createDefaultAppConfig();
  config.observability.requestLogs = false;
  config.APIKEYS = [
    { id: "multipart-image-quota", key: "image-limit", limits: { ipd: 1 } },
    { id: "multipart-token-quota", key: "token-limit", limits: { tpd: 1024 } },
    { id: "multipart-unlimited", key: "unlimited" }
  ];
  const plugin = new ClaudeCodeRouterPlugin(config);
  const pipeline = new GatewayRequestPipeline({
    getConfig: () => config,
    getPlugin: () => plugin,
    getCoreAuthToken: () => "fixture-core-token",
    getBrowserWebSearchMcpIntegration: () => undefined,
    getStatus: () => ({ coreEndpoint, endpoint: "http://127.0.0.1" })
  });
  const endpoint = await listen(t, createServer((request, response) => {
    const key = config.APIKEYS.find(candidate => request.headers.authorization === `Bearer ${candidate.key}`);
    void pipeline.proxyRequest(request, response, request.url, key).catch(error => {
      response.writeHead(502).end(String(error));
    });
  }));

  const form = new FormData();
  form.set("model", "fixture-image-model");
  form.set("prompt", "Edit the image.");
  form.append("image[]", new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0xff)], { type: "image/png" }), "input.png");
  const encoded = new Response(form);
  const contentType = encoded.headers.get("content-type");
  const body = await encoded.arrayBuffer();

  async function edit(key, requestBody = body) {
    return fetch(`${endpoint}/v1/images/edits`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": contentType },
      body: requestBody
    });
  }

  const malformed = await edit("image-limit", "missing multipart boundary");
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, "invalid_request_error");
  assert.equal(calls.length, 0);

  for (const key of ["image-limit", "token-limit", "unlimited"]) {
    const response = await edit(key);
    assert.equal(response.status, 200, await response.text());
    assert.deepEqual(calls.at(-1), { body: Buffer.from(body), contentType });
  }

  for (const [key, metric, used] of [["image-limit", "images", 1], ["token-limit", "tokens", 1024]]) {
    const response = await edit(key);
    assert.equal(response.status, 429);
    const { error } = await response.json();
    assert.equal(error.code, "rate_limit_exceeded");
    assert.equal(error.details.metric, metric);
    assert.equal(error.details.used, used);
  }
  assert.equal(calls.length, 3);
});

async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}
