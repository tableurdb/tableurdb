import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import regexp from "eslint-plugin-regexp";
import tseslint from "typescript-eslint";

/**
 * What runs what a value says: code read from text, HTML set from a value, a
 * command line handed to a shell. A test builds its own inputs and may.
 */
export const SECURITY_RULES = {
  "no-eval": "error",
  "no-new-func": "error",
  "no-restricted-imports": [
    "error",
    ...["child_process", "node:child_process"].map((name) => ({
      name,
      importNames: ["exec", "execSync"],
      message: "A shell reads the string: use execFile with an argument array.",
    })),
  ],
  "no-restricted-syntax": [
    "error",
    {
      selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
      message: "Render text or a trusted component, never HTML from a value.",
    },
    {
      selector:
        "CallExpression[callee.name=/^(spawn|spawnSync|execFile|execFileSync)$/] Property[key.name='shell'][value.value=true]",
      message: "A shell reads the string: pass the program and its arguments.",
    },
  ],
};

/** What Node gives a script without an import. */
const NODE_GLOBALS = Object.fromEntries(
  [
    "AbortSignal",
    "Buffer",
    "URL",
    "URLSearchParams",
    "console",
    "fetch",
    "process",
    "setTimeout",
    "clearTimeout",
    "structuredClone",
    "performance",
    "Blob",
    "FormData",
    "TextDecoder",
    "TextEncoder",
  ].map((name) => [name, "readonly"]),
);
const COMMONJS_GLOBALS = {
  require: "readonly",
  module: "writable",
  __dirname: "readonly",
};

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.turbo/**",
      "**/*.astro",
      "apps/site/src/**",
      "apps/site/.astro/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    ignores: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.test-helpers.ts",
      "**/e2e/**",
    ],
    rules: SECURITY_RULES,
  },
  {
    // A pattern that retries from every position takes seconds on a long
    // value built for it, and holds the whole process meanwhile. A test
    // reads what it wrote itself.
    ignores: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.test-helpers.ts",
      "**/*.test.mjs",
      "**/*.test.js",
    ],
    plugins: { regexp },
    rules: {
      "regexp/no-super-linear-backtracking": "error",
      "regexp/no-super-linear-move": "error",
    },
  },
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // `onClick={() => setOpen(true)}` is idiomatic React, not a bug.
      "@typescript-eslint/no-confusing-void-expression": [
        "error",
        { ignoreArrowShorthand: true },
      ],
      // React accepts async handlers; elsewhere a lost promise is still an error.
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "@typescript-eslint/no-unnecessary-condition": [
        "error",
        { allowConstantLoopConditions: "only-allowed-literals" },
      ],
      // A kind added later is named where each kind is: a `switch` over a
      // known list either names them all or says what the rest get.
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        { allowNumber: true, allowBoolean: true },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // Names (CONTRIBUTING.md): camelCase values, PascalCase types and
    // components, UPPER_SNAKE_CASE module constants. Property names follow
    // the data they describe (SQL rows, headers, SCIM), so they are free.
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/naming-convention": [
        "error",
        {
          selector: "default",
          format: ["camelCase"],
          leadingUnderscore: "allow",
        },
        // Constants the bundler defines at build time (`__NAME__`).
        {
          selector: "variable",
          filter: { regex: "^__[A-Z0-9_]+__$", match: true },
          format: null,
        },
        {
          selector: "variable",
          format: ["camelCase", "PascalCase", "UPPER_CASE"],
          leadingUnderscore: "allow",
        },
        { selector: "function", format: ["camelCase", "PascalCase"] },
        // A component received as a prop is rendered as <Icon />.
        {
          selector: "parameter",
          format: ["camelCase", "PascalCase"],
          leadingUnderscore: "allow",
        },
        { selector: "typeLike", format: ["PascalCase"] },
        { selector: "import", format: null },
        {
          selector: [
            "objectLiteralProperty",
            "objectLiteralMethod",
            "typeProperty",
            "enumMember",
          ],
          format: null,
        },
      ],
    },
  },
  {
    // The rules of hooks, and the React Compiler's: a component the compiler
    // cannot optimize safely is reported here instead of skipped silently.
    files: ["apps/web/**/*.{ts,tsx}", "packages/ui/**/*.{ts,tsx}"],
    ...reactHooks.configs.flat.recommended,
  },
  {
    // A journey's fixture is written as Playwright reads it: its `use` is no
    // hook of React, an empty pattern says it takes no other fixture, and
    // one that gives nothing is typed `void`.
    files: ["**/e2e/**"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
      "no-empty-pattern": "off",
      "@typescript-eslint/no-invalid-void-type": "off",
    },
  },
  {
    // The scripts, the integrations and the tools' own configuration are
    // plain JavaScript, in no TypeScript project: the rules that need types
    // are not asked of them.
    files: [
      "scripts/**/*.mjs",
      "integrations/**/*.js",
      "apps/*/*.mjs",
      "apps/site/scripts/*.mjs",
      "packages/*/*.mjs",
      "eslint.config.js",
    ],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      globals: NODE_GLOBALS,
    },
  },
  {
    // The automation tool that loads these nodes reads CommonJS, and takes
    // a credential as a class whose constructor sets its fields.
    files: ["integrations/n8n/**/*.js"],
    languageOptions: {
      sourceType: "commonjs",
      globals: { ...NODE_GLOBALS, ...COMMONJS_GLOBALS },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-extraneous-class": "off",
    },
  },
  {
    // An extension's page is a script of a browser's frame that has no
    // origin: it has the page and its window, and nothing of a server nor
    // of the network.
    files: ["integrations/extensions/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        ...Object.fromEntries(
          Object.keys(NODE_GLOBALS).map((name) => [name, "off"]),
        ),
        MessageChannel: "readonly",
        document: "readonly",
        window: "readonly",
      },
    },
  },
  {
    // Mocks return promises without awaiting, and assertions read loose JSON.
    files: ["**/*.test.ts", "**/*.test.tsx", "**/*.integration.test.ts"],
    rules: {
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
    },
  },
);
