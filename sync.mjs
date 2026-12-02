// Copia src/shared.js para dentro de public/index.html (entre os marcadores @@SHARED-START / @@SHARED-END).
import fs from "node:fs";
const src = fs.readFileSync(new URL("../src/shared.js", import.meta.url), "utf8").replace(/^export /gm, "").replace(/^\/\/.*\n/gm, "");
const f = new URL("../public/index.html", import.meta.url);
let html = fs.readFileSync(f, "utf8");
const A = "/*@@SHARED-START*/", B = "/*@@SHARED-END*/";
const i = html.indexOf(A), j = html.indexOf(B);
if (i < 0 || j < 0) throw new Error("marcadores não encontrados");
html = html.slice(0, i) + A + "\n" + src.trim() + "\n" + html.slice(j);
fs.chmodSync(f, 0o644);
fs.writeFileSync(f, html);
console.log("index.html atualizado com src/shared.js");
