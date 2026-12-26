import type { PageOrigin } from "./PageOrigin.js";
import type { PageDetail } from "./PageDetail.js";

export type PageRecognition = { characters: number, image_cover: number, hidden_text: number, origin: PageOrigin, detail: PageDetail | null, };
