# Reader model weights

The 4-bit weights for the in-browser reader (`onnx/model_q4.onnx` and `onnx/model_q4.onnx_data.part00`–`part05`, about 235 MB) are not kept in this repository.
Build them with `ml/chat-intent/export_browser.py` (see `ml/chat-intent/README.md`; `manifest.json` lists the base model, precision and expected sizes) and place them in `onnx/`.
The browser runtime it loads (`web/public/vendor/transformers/`) is not kept either; run `npm run vendor:reader` in `web/` after `npm ci` to copy it from `node_modules`.
Without these files, the "In this browser" reader cannot load; the plan chat still answers through the server readers.
