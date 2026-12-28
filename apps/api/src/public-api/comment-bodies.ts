import { columnNameSchema, COMMENT_CHARS } from "@tableurdb/core";
import { z } from "zod";

/** A comment as a program writes it, under the names it reads it by. */
export const commentBodySchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1)
      .max(COMMENT_CHARS)
      .describe(
        "What it says. `@[Name](id)`, an account's id as a field of people gives it, tells that person",
      ),
    replyTo: z
      .uuid()
      .optional()
      .describe(
        "The first comment of the thread it answers, which opens again if it was resolved",
      ),
    field: columnNameSchema
      .optional()
      .describe(
        "The field of the record it is about; without it, the record. A reply is about what it answers, and names none",
      ),
  })
  .strict();

export const resolveBodySchema = z
  .object({
    resolved: z
      .boolean()
      .default(true)
      .describe("False opens the thread again"),
  })
  .strict();
