import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const id = ({ entry }: { entry: string }) => entry.replace(/\.md$/, "");

export const collections = {
  /** What the site says of the product, once in each language. */
  pages: defineCollection({
    loader: glob({ pattern: "**/*.md", base: "src/content", generateId: id }),
    schema: z.object({
      /** The page's heading. */
      title: z.string(),
      /** Its name in the browser's tab and in a search engine. */
      name: z.string(),
      description: z.string().max(170),
      lede: z.string(),
      /** Its line in a list of pages. */
      short: z.string().optional(),
      order: z.number().default(0),
      /** Where to go from here: a link's words and its address. */
      next: z
        .array(z.strictObject({ text: z.string(), to: z.string() }))
        .default([]),
    }),
  }),
  /** The product's guides, by scripts/docs.mjs. */
  docs: defineCollection({
    loader: glob({
      pattern: "**/*.md",
      base: "src/generated/docs",
      generateId: id,
    }),
    schema: z.object({
      title: z.string(),
      description: z.string(),
      group: z.enum(["use", "operate", "connect", "integrate", "trust"]),
      depth: z.number(),
      /** Whether the page lists the parts its guide is cut into. */
      contents: z.boolean().default(false),
      source: z.url(),
      path: z.string(),
      order: z.number(),
    }),
  }),
  releases: defineCollection({
    loader: glob({
      pattern: "*.md",
      base: "src/generated/releases",
      generateId: id,
    }),
    schema: z.object({
      tag: z.string(),
      date: z.string(),
      /** The moment it was published, when GitHub gave it. */
      published: z.iso.datetime().optional(),
      url: z.url(),
      /** What the version brings, in the first sentences of its notes. */
      summary: z.string().default(""),
    }),
  }),
};
