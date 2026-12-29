import {
  columnNameSchema,
  COMMENT_CHARS,
  commentFilesSchema,
} from "@tableurdb/core";
import { z } from "zod";

const words = z
  .string()
  .trim()
  .max(COMMENT_CHARS)
  .describe(
    "What it says. `@[Name](id)`, an account's id as a field of people gives it, tells that person",
  );

/** A comment as a program writes it, under the names it reads it by. */
export const commentBodySchema = z
  .object({
    text: words
      .optional()
      .describe(
        `${words.description ?? ""}. A comment that carries \`files\` may do without`,
      ),
    files: commentFilesSchema
      .optional()
      .describe(
        "The files it carries, by the `key` each was answered when it was sent with `for=comment` under the same account",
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

/** A comment as an assistant writes it: it says something, and sends no file. */
export const spokenCommentSchema = commentBodySchema
  .omit({ files: true })
  .extend({ text: words.min(1) });
