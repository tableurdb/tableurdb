import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";

// The unit tests as `pnpm test` runs them, less those that read the
// sources as text (the conventions, the React Compiler's list): a
// mutation run rewrites its copy of the sources to hold every mutant at
// once, and what those tests check is the text, not what the code does
// (stryker.config.mjs).
export default mergeConfig(
  base,
  defineConfig({
    test: {
      // Every mutant at once, and what each test reaches written down: a
      // test of thousands of rows takes many times its usual time.
      testTimeout: 60_000,
      exclude: [
        ...configDefaults.exclude,
        "lib/react-compiler-part-*.test.ts",
        "lib/boot-notice.test.ts",
        "lib/empty-group-name.test.ts",
        "lib/journey-coverage.test.ts",
        "lib/loading-shapes.test.ts",
        "lib/native-titles.test.ts",
        "lib/notebook-surfaces.test.ts",
        "lib/quiet-toasts.test.ts",
        "lib/theme-colours.test.ts",
        "lib/written-dates.test.ts",
        "components/dev/ui-gallery.test.ts",
      ],
    },
  }),
);
