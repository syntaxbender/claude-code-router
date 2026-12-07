import type { ProviderPlugin } from "@the-next-ai/ai-gateway/plugins/sdk";
import { isMultipartFormData, requestBodyBytes } from "@ccr/core/gateway/http/body";

const codexImageEditEndpoint = "https://chatgpt.com/backend-api/codex/images/edits";
const integerFields = new Set(["n", "output_compression", "partial_images"]);

export const codexImageEditProviderHook = {
  key: "ccr-codex-multipart-image-edit",
  async transformRequest({ upstreamRequest, model }) {
    if (upstreamRequest.bodyEncoding !== "bytes" || !(upstreamRequest.body instanceof Uint8Array)) {
      return { ok: true, value: upstreamRequest };
    }
    const url = URL.parse(upstreamRequest.url);
    if (!url || url.origin + url.pathname !== codexImageEditEndpoint) {
      return { ok: true, value: upstreamRequest };
    }

    const headers = new Headers(upstreamRequest.headers);
    const contentType = headers.get("content-type") ?? undefined;
    if (!isMultipartFormData(contentType)) {
      return { ok: true, value: upstreamRequest };
    }

    try {
      const form = await new Response(requestBodyBytes(upstreamRequest.body), {
        headers: { "content-type": contentType }
      }).formData();
      const body = await codexImageEditBody(form);
      if (model) {
        body.model = model;
      }
      headers.delete("content-length");
      headers.set("content-type", "application/json");
      return {
        ok: true,
        value: { ...upstreamRequest, body, bodyEncoding: "json", headers: Object.fromEntries(headers) }
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Invalid multipart image edit request." };
    }
  }
} satisfies ProviderPlugin;

async function codexImageEditBody(form: FormData): Promise<Record<string, unknown>> {
  const fields: Record<string, unknown> = Object.create(null);
  const images: Array<{ image_url: string }> = [];

  for (const [name, value] of form) {
    if (name === "image" || /^image\[\d*\]$/.test(name)) {
      images.push(await imageReference(value));
      continue;
    }
    if (name === "images" || Object.hasOwn(fields, name)) {
      throw new Error(`Unexpected or repeated multipart field "${name}".`);
    }
    if (name === "mask") {
      fields.mask = await imageReference(value);
    } else if (typeof value !== "string") {
      throw new Error("Only image and mask fields accept file uploads.");
    } else if (integerFields.has(name)) {
      const number = Number(value);
      if (!/^-?\d+$/.test(value.trim()) || !Number.isSafeInteger(number)) {
        throw new Error(`${name} must be an integer.`);
      }
      fields[name] = number;
    } else if (name === "stream") {
      if (value !== "true" && value !== "false") {
        throw new Error("stream must be true or false.");
      }
      fields.stream = value === "true";
    } else {
      fields[name] = value;
    }
  }

  if (!images.length) {
    throw new Error("Provide an image file in the image or image[] field.");
  }
  return { ...fields, images };
}

async function imageReference(file: FormDataEntryValue): Promise<{ image_url: string }> {
  if (typeof file === "string" || !file.size || !/^image\/[a-z0-9.+-]+$/i.test(file.type)) {
    throw new Error("Each image or mask must be a non-empty image file.");
  }
  const data = Buffer.from(await file.arrayBuffer()).toString("base64");
  return { image_url: `data:${file.type};base64,${data}` };
}
