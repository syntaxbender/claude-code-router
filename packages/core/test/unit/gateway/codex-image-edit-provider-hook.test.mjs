import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultAppConfig } from "@ccr/core/config/default-config.ts";
import { createGatewayPlugin } from "@ccr/core/gateway/core-runtime/router-plugin.ts";

const editEndpoint = "https://chatgpt.com/backend-api/codex/images/edits";

async function createHook() {
  const plugin = await createGatewayPlugin({ plugin: { config: { appConfig: createDefaultAppConfig() } } });
  return plugin.providerHooks.find(hook => hook.key === "ccr-codex-multipart-image-edit");
}

async function multipartRequest(form, url = editEndpoint) {
  const response = new Response(form);
  const body = Buffer.from(await response.arrayBuffer());
  return {
    method: "POST", url, body, bodyEncoding: "bytes",
    headers: {
      "authorization": "Bearer fixture",
      "content-type": response.headers.get("content-type"),
      "content-length": String(body.length)
    }
  };
}

test("Codex image edits send multipart uploads as JSON references and preserve edit options", async () => {
  const hook = await createHook();
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0xff);
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0);
  const pngBlob = new Blob([png], { type: "image/png" });
  const form = new FormData();
  form.append("image", pngBlob, "first.png");
  form.append("image[]", new Blob([jpeg], { type: "image/jpeg" }), "second.jpg");
  form.set("mask", pngBlob, "mask.png");
  form.set("model", "unresolved-model");
  form.set("prompt", "Edit this image.");
  form.set("size", "1536x1024");
  form.set("output_format", "webp");
  form.set("output_compression", "70");
  form.set("n", "1");
  form.set("stream", "false");
  const upstreamRequest = await multipartRequest(form);
  const result = await hook.transformRequest({ upstreamRequest, model: "resolved-image-model" });
  const pngRef = { image_url: `data:image/png;base64,${Buffer.from(png).toString("base64")}` };
  const jpegRef = { image_url: `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}` };

  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    method: "POST", url: editEndpoint, bodyEncoding: "json",
    headers: { "authorization": "Bearer fixture", "content-type": "application/json" },
    body: {
      mask: pngRef, images: [pngRef, jpegRef], model: "resolved-image-model", prompt: "Edit this image.",
      size: "1536x1024", output_format: "webp", output_compression: 70, n: 1, stream: false
    }
  });
  assert.equal(upstreamRequest.bodyEncoding, "bytes");
  assert.match(upstreamRequest.headers["content-type"], /^multipart\/form-data;/);
});

test("Codex image-edit hook leaves other upstream routes and existing JSON edits untouched", async () => {
  const hook = await createHook();
  const form = new FormData();
  form.set("prompt", "Edit this image.");
  const requests = [
    await multipartRequest(form, "https://api.openai.com/v1/images/edits"),
    await multipartRequest(form, "https://chatgpt.com.example.test/backend-api/codex/images/edits"),
    await multipartRequest(form, "https://chatgpt.com/backend-api/codex/images/generations"),
    { url: editEndpoint, body: { images: [{ image_url: "https://example.test/input.png" }] }, bodyEncoding: "json" }
  ];
  for (const upstreamRequest of requests) {
    const result = await hook.transformRequest({ upstreamRequest });
    assert.equal(result.value, upstreamRequest);
  }
});

test("Codex multipart image edits reject requests without uploads", async () => {
  const hook = await createHook();
  const form = new FormData();
  form.set("prompt", "Edit this image.");
  const result = await hook.transformRequest({ upstreamRequest: await multipartRequest(form) });
  assert.equal(result.ok, false);
  assert.match(result.error, /Provide an image file/);
});
