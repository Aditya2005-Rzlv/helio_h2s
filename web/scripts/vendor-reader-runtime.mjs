// Copies the browser model runtime (Transformers.js and the ONNX Runtime Web files it loads)
// from node_modules into public/vendor/transformers, where lib/next/browserReader.ts loads it.
// Run after changing the @huggingface/transformers version:  npm run vendor:reader
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "vendor", "transformers");
mkdirSync(out, { recursive: true });
const files = [
  ["node_modules/@huggingface/transformers/dist/transformers.min.js", "transformers.min.js"],
  ["node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.mjs"],
  ["node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm-simd-threaded.asyncify.wasm"],
];
for (const [from, to] of files) {
  copyFileSync(join(root, from), join(out, to));
  console.log("copied", to);
}
