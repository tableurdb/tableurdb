import { LayoutDashboard, LockKeyhole, Plug } from "lucide-react";
import { describe, expect, it } from "vitest";
import { findSettings, folded } from "./admin-find";
import type { AdminSection } from "./admin-sections";

const sections: AdminSection[] = [
  {
    id: "overview",
    label: "Overview",
    icon: LayoutDashboard,
    pages: [{ to: "/admin", label: "Overview", keywords: "alerts, usage" }],
  },
  {
    id: "security",
    label: "Sécurité",
    icon: LockKeyhole,
    pages: [
      {
        to: "/admin/security",
        label: "Sécurité",
        keywords: "second facteur, mots de passe",
        settings: [
          { id: "policy-base-creation", name: "Qui peut créer des bases" },
          { id: "policy-trash-days", name: "Corbeille · Garder les éléments" },
        ],
      },
      {
        to: "/admin/security/relaxed",
        label: "Exigences assouplies",
        keywords: "TLS, HTTPS, réseaux privés",
      },
    ],
  },
  {
    id: "connections",
    label: "Connexions externes",
    icon: Plug,
    pages: [
      {
        to: "/admin/connections",
        label: "Connexions externes",
        keywords: "SMTP, SAML, syslog, TLS",
      },
      { to: "/admin/connections/api", label: "API d’administration" },
    ],
  },
];

const found = (typed: string) =>
  findSettings(sections, typed).map((section) =>
    section.pages.map((page) => page.to),
  );

describe("Find a setting", () => {
  it("finds the pages whose name, section or keywords hold every word", () => {
    expect(found("TLS")).toEqual([
      ["/admin/security/relaxed"],
      ["/admin/connections"],
    ]);
    expect(found("securite")).toEqual([
      ["/admin/security", "/admin/security/relaxed"],
    ]);
    expect(found("  second   FACTEUR ")).toEqual([["/admin/security"]]);
    expect(found("")).toEqual([
      ["/admin"],
      ["/admin/security", "/admin/security/relaxed"],
      ["/admin/connections", "/admin/connections/api"],
    ]);
  });

  it("finds a setting by its own name, and names it", () => {
    const settings = (typed: string) =>
      findSettings(sections, typed).flatMap((section) =>
        section.pages.flatMap((page) =>
          (page.settings ?? []).map((setting) => setting.id),
        ),
      );
    expect(found("qui peut creer")).toEqual([["/admin/security"]]);
    expect(settings("qui peut creer")).toEqual(["policy-base-creation"]);
    expect(settings("corbeille")).toEqual(["policy-trash-days"]);
    // Found by its page's words alone, a page names none of its settings.
    expect(found("second facteur")).toEqual([["/admin/security"]]);
    expect(settings("second facteur")).toEqual([]);
    expect(settings("")).toEqual([]);
  });

  it("finds nothing when a word is nowhere", () => {
    expect(found("kerberos")).toEqual([]);
    expect(found("TLS kerberos")).toEqual([]);
  });

  it("folds case and accents", () => {
    expect(folded("Réseaux PRIVÉS")).toBe("reseaux prives");
  });
});
