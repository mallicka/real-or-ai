import { afterEach, describe, expect, it } from "vitest";
import { entryExcludedMatch, excludedSourceMatch } from "../../scripts/lib/excluded";
import { ManifestError, validateManifest } from "../../scripts/lib/manifest";
import { buildPrompt, PROMPT_AXES } from "../../scripts/lib/prompts";
import { pickProvider } from "../../scripts/lib/providers";
import { CliError, resolveContentDir } from "../../scripts/lib/cli";

describe("manifest validation", () => {
  const real = { file: "raw/real/a.jpg", label: "real", source: "unsplash", license: "Unsplash License" };
  const ai = { file: "raw/ai/b.png", label: "ai", source: "flux-schnell-fal", license: "Apache-2.0", generator_model: "FLUX.1 [schnell]" };

  it("accepts valid entries", () => {
    expect(validateManifest([real, { ...ai, tags: ["age:30s"], focus_x: 0.5, focus_y: 0.4, approved: true }])).toHaveLength(2);
  });

  it("requires generator_model for ai and reports the entry index", () => {
    const { generator_model: _omit, ...noModel } = ai;
    void _omit;
    try {
      validateManifest([real, noModel]);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ManifestError);
      expect((e as ManifestError).problems.join("\n")).toMatch(/entry 1: generator_model/);
    }
  });

  it("rejects bad fields, unknown keys, duplicates, paths escaping the dir", () => {
    const bad = [
      { ...real, label: "fake" },
      { ...real, file: "../x.jpg" },
      { ...real, focus_x: 1.5, focus_y: 0.5 },
      { ...real, focus_x: 0.5 },
      { ...real, file: "y.jpg", extra: 1 },
      { ...real, file: "z.jpg", source_url: "not a url" },
      real,
      real,
    ];
    const msg = (() => {
      try {
        validateManifest(bad);
        return "";
      } catch (e) {
        return (e as Error).message;
      }
    })();
    for (const i of [0, 1, 2, 3, 4, 5]) expect(msg).toContain(`entry ${i}:`);
    expect(msg).toMatch(/entry 7: file .* duplicates entry 6/);
    expect(() => validateManifest({})).toThrow(/array/);
  });

  it("rejects file names that alias Object.prototype keys in state maps", () => {
    for (const file of ["__proto__", "constructor", "hasOwnProperty"]) {
      expect(() => validateManifest([{ ...real, file }]), file).toThrow(/reserved name/);
    }
    expect(validateManifest([{ ...real, file: "raw/__proto__.jpg" }])).toHaveLength(1);
  });
});

describe("excluded sources", () => {
  it("matches banned sources case-insensitively in any field", () => {
    expect(excludedSourceMatch(["ThisPersonDoesNotExist.com"])).toBeTruthy();
    expect(excludedSourceMatch(["https://www.craiyon.com/x"])).toBeTruthy();
    expect(excludedSourceMatch(["FFHQ dataset"])).toBeTruthy();
    expect(excludedSourceMatch(["https://generated.photos/faces/1"])).toBeTruthy();
    expect(excludedSourceMatch(["Generated Photos"])).toBeTruthy();
    expect(entryExcludedMatch({ source: "flux", generator_model: "StyleGAN2-FFHQ" })).toBeTruthy();
    expect(entryExcludedMatch({ source: "x", source_url: "https://thispersondoesnotexist.com" })).toBeTruthy();
  });
  it("allows legitimate sources", () => {
    expect(entryExcludedMatch({ source: "unsplash", source_url: "https://unsplash.com/photos/abc" })).toBeNull();
    expect(entryExcludedMatch({ source: "flux-schnell-fal", generator_model: "FLUX.1 [schnell]" })).toBeNull();
    expect(excludedSourceMatch([undefined, null, ""])).toBeNull();
  });
});

describe("prompt builder", () => {
  const prompts = Array.from({ length: 400 }, () => buildPrompt());

  it("is diverse across axes", () => {
    const tagsOf = (prefix: string) => new Set(prompts.flatMap((p) => p.tags.filter((t) => t.startsWith(prefix))));
    expect(tagsOf("age:").size).toBe(6);
    expect(tagsOf("gender:").size).toBe(3);
    expect(tagsOf("skin:").size).toBe(6);
    expect(tagsOf("setting:").size).toBeGreaterThanOrEqual(6);
    expect(new Set(prompts.map((p) => p.prompt)).size).toBeGreaterThan(390);
  });

  it("always describes adults, never children, names, celebrities, text or logos", () => {
    const banned = /\b(child|children|kid|boy|girl|teen|teenager|baby|toddler|minor|celebrity|famous|actor|actress|singer|politician|named|lookalike)\b/i;
    for (const { prompt } of prompts) {
      expect(prompt).toMatch(/\badult\b/);
      expect(prompt).toMatch(/no text, no logos/);
      expect(prompt).not.toMatch(banned);
      // no capitalised proper-noun-looking words beyond the start
      expect(prompt.slice(1)).not.toMatch(/\b[A-Z][a-z]+\b/);
    }
    for (const axis of Object.values(PROMPT_AXES)) for (const o of axis) expect(o.text).not.toMatch(banned);
  });

  it("uses the injected randomness source", () => {
    expect(buildPrompt(() => 0)).toEqual(buildPrompt(() => 0));
  });
});

describe("cli helpers", () => {
  it("picks a provider by available key", () => {
    expect(pickProvider(undefined, { FAL_KEY: "k" })).toBe("fal");
    expect(pickProvider(undefined, { REPLICATE_API_TOKEN: "t" })).toBe("replicate");
    expect(pickProvider("replicate", { FAL_KEY: "k", REPLICATE_API_TOKEN: "t" })).toBe("replicate");
    expect(() => pickProvider(undefined, {})).toThrow(CliError);
    expect(() => pickProvider("fal", { REPLICATE_API_TOKEN: "t" })).toThrow(/FAL_KEY/);
    expect(() => pickProvider("midjourney", { FAL_KEY: "k" })).toThrow(/--provider/);
  });
  describe("resolveContentDir", () => {
    const saved = process.env.CONTENT_DIR;
    afterEach(() => {
      if (saved === undefined) delete process.env.CONTENT_DIR;
      else process.env.CONTENT_DIR = saved;
    });

    it("resolves the content dir relative to cwd", () => {
      delete process.env.CONTENT_DIR;
      expect(resolveContentDir("/abs/x", "/repo")).toBe("/abs/x");
      expect(resolveContentDir(undefined, "/work/repo")).toMatch(/real-or-ai-assets$/);
    });

    it("uses CONTENT_DIR when no --dir is given", () => {
      process.env.CONTENT_DIR = "/tmp/portrait-assets";
      expect(resolveContentDir(undefined, "/work/repo")).toBe("/tmp/portrait-assets");
      expect(resolveContentDir("/abs/x", "/work/repo")).toBe("/abs/x");
    });
  });
});
