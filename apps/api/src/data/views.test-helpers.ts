import type { ViewAuthor } from "./views.js";

/** An account no rule narrows, who may make links: the owner of a base. */
export const ownerOf = (userId: string): ViewAuthor => ({
  userId,
  hidden: new Set(),
  publishes: true,
  mayOffer: () => Promise.resolve(true),
  managesMembers: true,
});
