import { useEffect, useState } from "react";

/**
 * What a person types to find rows, and the same text once they have
 * stopped typing: the rows are asked for then, not at each key.
 */
export function useSearch(): {
  typed: string;
  setTyped: (text: string) => void;
  asked: string;
} {
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  return { typed, setTyped, asked };
}
