// Writing a file the renderer hands over (an edited mesh): checked here, away from Electron, so it can be tested.

const fs = require("fs");
const path = require("path");

const MAX_BYTES = 512 * 1024 * 1024; // a mesh export is megabytes; this only stops a runaway array

/** A plain file name: no folders, no dot-only names, no odd characters. */
function safeName(name) {
  const base = path.basename(String(name)).replace(/[^\w.\-]+/g, "_");
  return /^\.*$/.test(base) ? "export.bin" : base;
}

/** Write bytes (an ArrayBuffer or typed array, never text or an array-like object) into dir; returns the path. */
function writeExport(dir, name, bytes) {
  let buf;
  if (bytes instanceof ArrayBuffer) buf = Buffer.from(bytes);
  else if (ArrayBuffer.isView(bytes)) buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  else throw new Error("the file contents must be binary data");
  // Only meshes: a renderer that can write any name could drop an .exe and then name it as llama-server in settings.
  if (!/\.glb$/i.test(safeName(name))) throw new Error("only .glb mesh files can be saved here");
  if (buf.length > MAX_BYTES) throw new Error("that file is too large to save here");
  const out = path.join(dir, safeName(name));
  fs.writeFileSync(out, buf);
  return out;
}

module.exports = { safeName, writeExport };
