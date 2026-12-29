import type { ExportRows } from "./types";
const whole = (n: number) => n.toLocaleString("en-GB");

export function wordRowChoices(total: number): { doc: ExportRows[]; data: ExportRows[] } {
  return {
    doc: [...new Set([Math.min(20,total),Math.min(10,total)])].map(n=>({ value: String(n), label: "First " + whole(n), count:n })),
    data: [{ value:"all", label:"All "+whole(total),count:total }, ...(total>1000?[{ value:"1000",label:"First 1,000",count:1000 }]:[])],
  };
}

export function lineRowChoices(total: number): { doc: ExportRows[]; data: ExportRows[] } {
  return {
    doc: total>10
      ? [{value:"10",label:"First 10",count:10},{value:"all",label:"All "+whole(total),count:total},{value:"sample",label:"Random sample of 10",count:10}]
      : [{value:"all",label:"All "+whole(total),count:total}],
    data: [{value:"all",label:"All "+whole(total),count:total}],
  };
}

/** Uniform sample without replacement, in the original order, reproducible from its seed. */
export function sampleIndices(total: number, count: number, seed: number): number[] {
  let state=seed>>>0;
  const random=()=> {
    state=(state+0x6d2b79f5)>>>0;
    let n=Math.imul(state^(state>>>15),state|1);
    n^=n+Math.imul(n^(n>>>7),n|61);
    return ((n^(n>>>14))>>>0)/4294967296;
  };
  const picked=new Set<number>();
  for(let j=total-count;j<total;j++){
    const i=Math.floor(random()*(j+1));
    picked.add(picked.has(i)?j:i);
  }
  return [...picked].sort((a,b)=>a-b);
}
