import init, { BrowserWorkspace } from "virtual:corpuswright-wasm";
let workspace: BrowserWorkspace | undefined;
let ready: Promise<unknown> | undefined;
let keynessGeneration = 0;
const yieldToWorker = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function commandOf(name: string, args: Record<string, unknown>) {
  if (!workspace) throw Error("No corpus is open.");
  return JSON.parse(workspace.command(name, JSON.stringify(args), new Date().toISOString()));
}
type Request = { id: number; command: string; args: Record<string, unknown> };
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(value: unknown): void };
scope.onmessage = async ({ data }) => {
  const { id, command, args } = data;
  try {
    ready ??= init();
    await ready;
    let answer: unknown;
    if (["loadPackage", "loadFiles", "build_analysis_corpus_command", "query_keyness_command", "cancel_keyness_command"].includes(command)) {
      keynessGeneration++;
    }
    if (command === "query_keyness_chance_command" || command === "query_keyness_command") {
      const generation = ++keynessGeneration;
      const chance = command === "query_keyness_chance_command";
      commandOf(chance ? "begin_keyness_chance" : "begin_keyness", args);
      while (generation === keynessGeneration) {
        const until = performance.now() + 12;
        do {
          answer = commandOf(chance ? "step_keyness_chance" : "step_keyness", {});
          if (answer !== null) {
            scope.postMessage({id, answer});
            return;
          }
        } while (performance.now() < until);
        await yieldToWorker();
      }
      throw Error("Key words request was cancelled.");
    }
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
      answer = commandOf(command, args);
    }
    scope.postMessage({ id, answer });
  } catch (error) {
    scope.postMessage({ id, error: String(error) });
  }
};
