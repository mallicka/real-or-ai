import { randomInt } from "node:crypto";

/**
 * Prompt builder for AI portraits that mimic the real pool's candid / stock style
 * (IMAGE-SOURCING.md §4 distribution matching). Always adults, never named or famous
 * people, no text or logos. Each axis also becomes a private coarse tag.
 */
type Option = { text: string; tag: string };

const AGES: Option[] = [
  { text: "in their early 20s", tag: "age:20s" },
  { text: "in their late 20s", tag: "age:20s" },
  { text: "in their 30s", tag: "age:30s" },
  { text: "in their 40s", tag: "age:40s" },
  { text: "in their 50s", tag: "age:50s" },
  { text: "in their 60s", tag: "age:60s" },
  { text: "in their 70s", tag: "age:70s" },
];

const GENDERS: Option[] = [
  { text: "woman", tag: "gender:woman" },
  { text: "man", tag: "gender:man" },
  { text: "androgynous person", tag: "gender:androgynous" },
];

const SKIN: Option[] = [
  { text: "very fair skin", tag: "skin:1" },
  { text: "fair skin with freckles", tag: "skin:1" },
  { text: "light olive skin", tag: "skin:2" },
  { text: "medium tan skin", tag: "skin:3" },
  { text: "warm brown skin", tag: "skin:4" },
  { text: "deep brown skin", tag: "skin:5" },
  { text: "very dark skin", tag: "skin:6" },
];

const SETTINGS: Option[] = [
  { text: "in an ordinary home kitchen", tag: "setting:kitchen" },
  { text: "at a desk in an open-plan office", tag: "setting:office" },
  { text: "on a busy city street", tag: "setting:street" },
  { text: "in a public park", tag: "setting:park" },
  { text: "at a small table in a cafe", tag: "setting:cafe" },
  { text: "in a living room with a sofa behind them", tag: "setting:home" },
  { text: "at a bus stop", tag: "setting:street" },
  { text: "in a neighbourhood grocery store aisle", tag: "setting:shop" },
  { text: "on a suburban front porch", tag: "setting:home" },
  { text: "in a workshop with tools on the wall", tag: "setting:work" },
];

const FRAMING: Option[] = [
  { text: "head-and-shoulders portrait", tag: "framing:head-shoulders" },
  { text: "waist-up environmental portrait", tag: "framing:waist-up" },
  { text: "chest-up portrait, slightly off-centre", tag: "framing:chest-up" },
];

const LIGHTING: Option[] = [
  { text: "soft indirect window light", tag: "light:window" },
  { text: "overcast daylight", tag: "light:overcast" },
  { text: "late afternoon sun", tag: "light:golden" },
  { text: "mixed fluorescent overhead light", tag: "light:indoor" },
  { text: "warm tungsten lamp light", tag: "light:tungsten" },
  { text: "bright midday sun with hard shadows", tag: "light:harsh" },
];

const CAMERA: Option[] = [
  { text: "shot on a smartphone camera, slight noise", tag: "camera:phone" },
  { text: "casual phone snapshot", tag: "camera:phone" },
  { text: "shot on a DSLR with a 50mm lens", tag: "camera:dslr" },
  { text: "stock photo style, 35mm lens", tag: "camera:dslr" },
];

const EXPRESSION: Option[] = [
  { text: "relaxed neutral expression", tag: "expr:neutral" },
  { text: "gentle smile", tag: "expr:smile" },
  { text: "laughing mid-conversation", tag: "expr:laugh" },
  { text: "thoughtful look, glancing away from the camera", tag: "expr:away" },
];

const EXTRAS: Option[] = [
  { text: "", tag: "" },
  { text: "", tag: "" },
  { text: "wearing glasses", tag: "glasses" },
  { text: "wearing a knit sweater", tag: "" },
  { text: "wearing a work uniform", tag: "" },
  { text: "wearing a casual t-shirt", tag: "" },
];

const SUFFIX =
  "candid, realistic, natural skin texture, ordinary everyday person, unretouched, " +
  "no text, no logos, no watermark";

export const PROMPT_AXES = { AGES, GENDERS, SKIN, SETTINGS, FRAMING, LIGHTING, CAMERA, EXPRESSION, EXTRAS };

export type Rand = (maxExclusive: number) => number;
const pick = (opts: Option[], rand: Rand) => opts[rand(opts.length)];

export function buildPrompt(rand: Rand = randomInt): { prompt: string; tags: string[] } {
  const age = pick(AGES, rand);
  const gender = pick(GENDERS, rand);
  const skin = pick(SKIN, rand);
  const setting = pick(SETTINGS, rand);
  const framing = pick(FRAMING, rand);
  const light = pick(LIGHTING, rand);
  const camera = pick(CAMERA, rand);
  const expr = pick(EXPRESSION, rand);
  const extra = pick(EXTRAS, rand);
  const subject = `an adult ${gender.text} ${age.text} with ${skin.text}`;
  const parts = [
    `${framing.text} photo of ${subject} ${setting.text}`,
    extra.text,
    expr.text,
    light.text,
    camera.text,
    SUFFIX,
  ].filter(Boolean);
  const tags = [age, gender, skin, setting, framing, light, camera, expr, extra]
    .map((o) => o.tag)
    .filter(Boolean);
  return { prompt: parts.join(", "), tags: [...new Set(tags)] };
}
