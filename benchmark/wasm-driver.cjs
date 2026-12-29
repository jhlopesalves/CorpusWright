// JSON-lines adapter for the exact same public browser commands.
const fs = require("node:fs");
const readline = require("node:readline");
const {BrowserWorkspace} = require("./material/wasm/corpuswright_web.js");
let workspace = new BrowserWorkspace("en");
const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
input.on("line", line => {
  try {
    const req = JSON.parse(line);
    let value = null;
    if (req.op === "reset") {
      workspace.free(); workspace = new BrowserWorkspace(req.language);
    } else if (req.op === "text") {
      workspace.add_text(req.path,req.text);
    } else if (req.op === "package") {
      value = JSON.parse(workspace.load_package(fs.readFileSync(req.path),req.sha256));
    } else if (req.op === "annotation") {
      value = JSON.parse(workspace.attach_annotation(fs.readFileSync(req.path)));
    } else if (req.op === "command") {
      value = JSON.parse(workspace.command(req.name,JSON.stringify(req.args),"1970-01-01T00:00:00Z"));
    } else throw new Error("Unrecognised operation");
    console.log(JSON.stringify({value}));
  } catch (error) {
    console.log(JSON.stringify({error: String(error)}));
  }
});
