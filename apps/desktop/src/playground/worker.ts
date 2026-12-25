import init, { BrowserWorkspace } from "virtual:corpuswright-wasm";
let workspace: BrowserWorkspace | undefined;
let ready: Promise<unknown> | undefined;
type Request = { id: number; command: string; args: Record<string, unknown> };
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(value: unknown): void };
scope.onmessage = async ({ data }) => {
  const { id, command, args } = data;
  try {
    ready ??= init();
    await ready;
    let answer: unknown;
    if (command === "loadPackage") {
      workspace?.free();
      workspace = new BrowserWorkspace("en");
      answer = JSON.parse(workspace.load_package(new Uint8Array(args.bytes as ArrayBuffer), args.sha256 as string));
      workspace.set_ngram_dates(args.datesComparable === true);
    } else if (command === "prepareLocal") {
      answer = null;
    } else if (command === "loadFiles") {
      workspace?.free();
      workspace = new BrowserWorkspace(args.language as string);
      const rejected: string[] = [];
      let total=0, accepted=0;
      for (const file of args.files as Array<{name:string; bytes:ArrayBuffer}>) {
        try {
          total+=workspace.add_bytes(file.name,new Uint8Array(file.bytes));
          accepted++;
        } catch { rejected.push(file.name); }
      }
      if(total>30_000_000) { workspace.free(); workspace=undefined; throw Error("The texts exceed 30 MB."); }
      answer={accepted,rejected};
    } else if (command === "readText") {
      answer = workspace!.read_text(args.path as string);
    } else if (command === "addNgramPackage") {
      answer=JSON.parse(workspace!.add_ngram_package(new Uint8Array(args.bytes as ArrayBuffer),args.sha256 as string,
        new Uint8Array(args.lemmas as ArrayBuffer),args.hasLemmas===true,args.texts as number,args.tokens as number));
    } else if (command === "activateNgramGroup") {
      workspace!.activate_ngram_group(args.language as string);answer=null;
    } else if (command === "clearNgramPackages") {
      workspace!.clear_ngram_packages();answer=null;
    } else if (command === "readNgramContext") {
      answer=JSON.parse(workspace!.read_ngram_context(args.corpusId as string,JSON.stringify(args.query)));
    } else if (command === "attachNgramLemmas") {
      workspace!.attach_ngram_lemmas(new Uint8Array(args.bytes as ArrayBuffer));
      answer = null;
    } else if (command === "attachAnnotation") {
      answer = JSON.parse(workspace!.attach_annotation(new Uint8Array(args.bytes as ArrayBuffer)));
    } else {
      if (!workspace) throw Error("No corpus is open.");
      answer = JSON.parse(workspace.command(command, JSON.stringify(args), new Date().toISOString()));
    }
    scope.postMessage({ id, answer });
  } catch (error) {
    scope.postMessage({ id, error: String(error) });
  }
};
