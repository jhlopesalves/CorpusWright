import { expect } from "@wdio/globals";
import { buildAnalysis, openProject, project, startApplication, twelve, view } from "./application.js";
import type { KeynessResult } from "../../src/generated/KeynessResult.js";
import type { KeynessWordResult } from "../../src/generated/KeynessWordResult.js";

const result: KeynessResult = {
  a:{texts:6,contributingTexts: 6, tokens:1400},b:{texts:6,contributingTexts: 6, tokens:900},wordsCompared:4,testAvailable:true,keyWords:4,
  rows:["garden","roads","minister","counterrevolutionaries"].map((word,i)=>({
    word,a:{occurrences:25+i,texts:5,dp:.25,randomDp:.1},b:{occurrences:i?4:0,texts:i?3:0,dp:i?.2:null,randomDp:i?.1:null},
    evidence:80-i*10,adjustedP:.001,isKey:true,fittedRateA:.04,fittedRateB:.02,directionDisagreement:false,isStopword:false,log2Ratio:i===1?-2:3,ratio:i?2**(i===1?-2:3):null,
    low:i?.1:null,high:i?3:null,shrunken:i===1?-1.8:2.6,shrunkenLow:-2,shrunkenHigh:4,
  })),
};
const detail: KeynessWordResult = {
  word:"garden",a:[{id:0,title:"Reports",occurrences:5,tokens:100}],
  b:[{id:6,title:"Letters",occurrences:2,tokens:100}],
  subcorpora:[{name:"Reports",path:"reports",occurrences:5,tokens:100,texts:1,expectedOccurrences:3.5},{name:"Letters",path:"letters",occurrences:2,tokens:100,texts:1,expectedOccurrences:3.5}],
  directionInfluence:null,shuffle:{counts:[4,10,20,4],noneInA:0,allInA:0,log2Extent:4,observed:3,atLeastAsLarge:0,shuffles:2000},
};
async function openKeyness(size:number):Promise<void>{
  await startApplication(size);
  await openProject(project.name,twelve);
  await buildAnalysis(true,twelve);
  for(const [command,value] of Object.entries({
    cancel_keyness_command:null,query_keyness_command:result,query_keyness_word_command:detail,query_keyness_previews_command:{aTexts:6,bTexts:6,rows:result.rows.map(row=>({word:row.word,a:[5],b:[2]}))},
    query_keyness_chance_command:{bands:[{rate:10,q95:2,q99:3}],keyWordsByChance:[0,0],shuffles:300},
  })){
    const mock=await browser.tauri.mock(command);await mock.mockResolvedValue(value);
  }
  await view("corpus").click();
  await $("button=Compare subcorpora").click();
  await expect($(".key-summary h2")).toHaveText("garden");
}
describe("Key words",()=>{
  for(const size of [12,16,20]){
    it(`fits the four views at text size ${size}`,async()=>{
      await browser.setViewport({width:1440,height:900});await openKeyness(size);
      await expect($("#scope-anchor")).not.toBeDisplayed();
      for(const width of [390,760,1000,1024,1440,1920]){
        await browser.setViewport({width,height:900});
        for(const name of ["Estimates","Texts","Table","Words"]){
          await $(".key-tools").$(`button=${name}`).click();
          await expect($(".key-stage")).toBeDisplayed();
          await expect($(".key-summary h2")).toHaveText("garden");
          const readGeometry=()=>browser.execute(async()=>{
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const pane=document.querySelector("#keyness-view")!;
            const boxes=[...document.querySelector(".frame-bar-content")!.children]
              .filter(element=>element.getClientRects().length>0).map(element=>element.getBoundingClientRect());
            const intersects=(a:DOMRect,b:DOMRect)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>.5
              && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>.5;
            return {
              pageOverflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
              paneOverflow:pane.scrollWidth-pane.clientWidth,
              headerOverlap:boxes.some((a,i)=>boxes.slice(i+1).some(b=>intersects(a,b))),
              brokenWords:[...pane.querySelectorAll(".key-table .key-row-word")].filter(element=>{
                const range=document.createRange();
                range.selectNodeContents(element);
                return range.getClientRects().length>1;
              }).map(element=>element.textContent),
            };
          });
          const expected={width,name,pageOverflow:0,paneOverflow:0,headerOverlap:false,brokenWords:[]};
          expect({width,name,...await readGeometry()}).toEqual(expected);
          if(name==="Table"){
            const rate=await $(".key-options select:has(option[value=\"1000000\"])");
            await rate.selectByAttribute("value","1000000");
            expect({width,name,...await readGeometry()}).toEqual(expected);
            await rate.selectByAttribute("value","none");
          }
        }
      }
      await $(".key-tools").$("button=Table").click();
      await $(".key-table").$("button=roads").click();
      await expect($(".key-summary h2")).toHaveText("roads");
      await $(".key-tools").$("button=Estimates").click();
      await expect($(".key-summary h2")).toHaveText("roads");
      await $("#keyness-view").$("button=Key parts of speech").click();
      await expect($("#keyness-view").$("h2=Corpus not annotated")).toBeDisplayed();
      await view("words").click();
      await expect($("#scope-anchor")).toBeDisplayed();
    });
  }
});
