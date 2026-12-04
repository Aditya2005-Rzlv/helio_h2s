import { NextRequest, NextResponse } from "next/server";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Serves the browser copy of the fine-tuned reader (public/models/helios-reader, written by
// ml/chat-intent/export_browser.py). The weights are stored in parts; this route sends them as
// one streamed file, which is what the browser runtime asks for. Only the listed files are served.

const ROOT = path.join(process.cwd(), "public", "models", "helios-reader");
const TYPES: Record<string, string> = { ".json": "application/json", ".jinja": "text/plain; charset=utf-8", ".onnx": "application/octet-stream" };
const PLAIN = new Set(["manifest.json", "config.json", "generation_config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "added_tokens.json", "chat_template.jinja"]);
const CACHE = "public, max-age=31536000, immutable";

interface Manifest {
  version: string;
  file: string;
  data: string;
  dataBytes: number;
  dataParts: number;
}

async function manifest(): Promise<Manifest | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(ROOT, "manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

async function* chunks(files: string[]): AsyncGenerator<Uint8Array> {
  for (const file of files) {
    for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
      const b = chunk as Buffer;
      yield new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    }
  }
}

function streamFiles(files: string[]): ReadableStream<Uint8Array> {
  const it = chunks(files);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await it.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await it.return(undefined);
    },
  });
}

export async function GET(_req: NextRequest, { params }: { params: { path: string[] } }) {
  const m = await manifest();
  if (!m) return NextResponse.json({ error: "The browser model is not part of this deployment." }, { status: 404 });
  // Addresses carry the export's version (v/<version>/...) so a new export is never read from an old cache.
  const segs = params.path ?? [];
  const versioned = segs[0] === "v" && segs.length > 2;
  if (versioned && segs[1] !== m.version) return NextResponse.json({ error: "This model version is no longer served." }, { status: 404 });
  const rel = (versioned ? segs.slice(2) : segs).join("/");
  if (rel === "manifest.json") return NextResponse.json(m, { headers: { "Cache-Control": "no-store" } });

  if (rel === m.data) {
    const parts = Array.from({ length: m.dataParts }, (_, n) => path.join(ROOT, `${m.data}.part${String(n).padStart(2, "0")}`));
    // No Content-Length: the weights are larger than the host allows for a sized response, so they
    // go out as a chunked stream. The browser reads the size from the manifest instead.
    return new Response(streamFiles(parts), { headers: { "Content-Type": "application/octet-stream", "X-Content-Bytes": String(m.dataBytes), "Cache-Control": CACHE } });
  }
  if (rel !== m.file && !PLAIN.has(rel)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const file = path.join(ROOT, rel);
  try {
    const stat = await fs.stat(file);
    return new Response(streamFiles([file]), { headers: { "Content-Type": TYPES[path.extname(rel)] ?? "application/octet-stream", "Content-Length": String(stat.size), "Cache-Control": CACHE } });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
