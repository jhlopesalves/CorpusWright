import { expect } from "@wdio/globals";
import { buildAnalysis, openProject, startApplication, twelve, view } from "./application.js";

const annotated = {
  ...twelve, answers: { ...twelve.answers, overview: { ...twelve.answers.overview, annotationAvailable: true } },
};
const themes = ["wright-light", "wright-dark", "high-contrast-light", "high-contrast-dark"];

describe("the menus of Words and Search", () => {
  for (const fontSize of [12, 16, 20]) {
    it(`have the ground and the ink of the theme at a text size of ${fontSize}`, async () => {
      await startApplication(fontSize);
      await openProject(undefined, annotated);
      await buildAnalysis(true, annotated);
      await view("search").click();
      await $(".search-view .ask-query").setValue("the");
      await browser.keys("Enter");
      for (const [name, tab, menus] of [["words", "Lemmas", 3], ["words", "Types", 3], ["search", "Concordance", 1],
        ["search", "Collocates", 1], ["search", "Dispersion", 1]] as const) {
        await view(name).click();
        await $(`.${name}-view`).$(`button=${tab}`).click();
        await expect($(`.${name}-view select`)).toBeExisting();
        for (const theme of themes) {
          for (const width of [760, 1024, 1200, 1920]) {
            await browser.setViewport({ width, height: 800 });
            const faults = await browser.execute(async (chosen) => {
              document.documentElement.dataset.theme = chosen;
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              await Promise.allSettled(document.getAnimations().map(({ finished }) => finished));
              const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
              // A ground can be translucent, so every layer under it is painted first.
              const luminance = (colours: string[]): number => {
                for (const colour of colours) {
                  context.fillStyle = colour;
                  context.fillRect(0, 0, 1, 1);
                }
                return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).reduce((sum, channel, index) => {
                  const value = channel / 255;
                  const linear = value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
                  return sum + linear * [0.2126, 0.7152, 0.0722][index]!;
                }, 0);
              };
              const shown = [...document.querySelectorAll("select")].filter((menu) => menu.getClientRects().length > 0);
              const found = shown.flatMap((menu) => {
                const style = getComputedStyle(menu);
                const layers = ["#fff"];
                for (let element: Element | null = menu; element; element = element.parentElement) {
                  layers.splice(1, 0, getComputedStyle(element).backgroundColor);
                }
                const [ground, ink] = [luminance(layers), luminance([...layers, style.color])];
                const contrast = (Math.max(ground, ink) + 0.05) / (Math.min(ground, ink) + 0.05);
                context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                const room = menu.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                const arrow = style.backgroundImage.includes("gradient")
                  || parseFloat(getComputedStyle(menu.parentElement!, "::after").borderBottomWidth) > 0;
                const cut = [...menu.selectedOptions].filter(({ text }) => context.measureText(text).width > room + 1);
                return [
                  ...(style.appearance === "none" ? [] : [`${menu.id}: drawn by the system`]),
                  ...(arrow ? [] : [`${menu.id}: no arrow`]),
                  ...(contrast >= 4.5 ? [] : [`${menu.id}: contrast ${contrast.toFixed(1)}, ${style.color} on ${style.backgroundColor}`]),
                  ...cut.map(({ text }) => `${menu.id}: “${text}” is cut`),
                ];
              });
              return { menus: shown.length, found };
            }, theme);
            expect({ tab, theme, width, ...faults }).toEqual({ tab, theme, width, menus, found: [] });
          }
        }
      }
    });
  }
});
