import { lingui } from "@lingui/vite-plugin";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

// The API serves the built files on its own origin (ADR 0011). In
// development, this server forwards the API's paths to it, so the browser
// sees one origin there too. The API speaks HTTPS only (ADR 0029), with a
// certificate of the instance's own authority: on this machine's loopback,
// the forward does not check it.
const api = process.env.TABLEURDB_API ?? "https://localhost:4000";
const forward = { target: api, changeOrigin: false, secure: false };

/** Built files worth a compressed copy: text, a kibibyte or more. */
const COMPRESSIBLE = /\.(?:js|css|svg|json|txt)$/;
const SMALLEST = 1024;

/**
 * Leaves a Brotli and a gzip copy beside each text file of the build. The
 * API sends the copy the browser accepts: compressed once here, as small
 * as it gets, rather than again at every request.
 */
function compressedCopies(): Plugin {
  let folder = "dist";
  return {
    name: "compressed-copies",
    apply: "build",
    configResolved(config) {
      folder = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const names = await readdir(folder, { recursive: true }).catch(
        () => [] as string[],
      );
      await Promise.all(
        names
          .filter((name) => COMPRESSIBLE.test(name))
          .map(async (name) => {
            const file = join(folder, name);
            const bytes = await readFile(file);
            if (bytes.length < SMALLEST) return;
            const [brotli, gzipped] = await Promise.all([
              promisify(brotliCompress)(bytes, {
                params: {
                  [constants.BROTLI_PARAM_QUALITY]:
                    constants.BROTLI_MAX_QUALITY,
                  [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
                },
              }),
              promisify(gzip)(bytes, { level: constants.Z_BEST_COMPRESSION }),
            ]);
            await Promise.all([
              writeFile(`${file}.br`, brotli),
              writeFile(`${file}.gz`, gzipped),
            ]);
          }),
      );
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    // Lingui's macros compile messages first, then the React Compiler runs.
    babel({
      plugins: ["@lingui/babel-plugin-lingui-macro"],
      presets: [reactCompilerPreset()],
    }),
    // A translation that cannot be compiled stops the build: it would
    // otherwise be shown as it is written, braces and all.
    lingui({ failOnCompileError: true }),
    tailwindcss(),
    compressedCopies(),
  ],
  resolve: {
    // Every `zod` of the bundle, the packages' included (`lib/zod-jitless.ts`).
    alias: [
      {
        find: /^zod$/,
        replacement: resolve(import.meta.dirname, "lib/zod-jitless.ts"),
      },
    ],
  },
  server: {
    port: 3000,
    strictPort: true,
    proxy: {
      "/api": forward,
      "/trpc": forward,
      "/auth": forward,
      "/health": forward,
      "/ready": forward,
      // Secret addresses PUBLIC_URL hands out: calendar feeds, webhooks.
      "/ical": forward,
      "/hooks": forward,
      // The pages of the operator's extensions, which a dashboard frames.
      "/extensions": forward,
      "/ws": { ...forward, ws: true },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    // Hashed file names under /assets: the API caches them for a year.
    assetsDir: "assets",
    // The libraries every page needs are one file, 906 kB (some 230 kB
    // as sent): anything else that grows past it is still said. The chart
    // library is a file of its own, 554 kB, asked for with the first
    // dashboard and already cut to the parts drawn.
    chunkSizeWarningLimit: 950,
    rolldownOptions: {
      // The compressed copies are made after the bundle, at the smallest
      // size, which takes longer than the bundle itself: known, and said
      // at every build otherwise.
      checks: { bundlerTimings: false },
      output: {
        // A browser asks this server for six files at a time, each a
        // round trip: left to the bundler, what every page needs was 45
        // files, and a table's page 115. What every page needs is two
        // files beside the bundler's own few lines, the libraries apart
        // from the app's own code, which changes with every version; what
        // several pages share goes by who shares it, the parts under
        // 20 kB with their nearest. What draws a field and fills a form is
        // named apart: a visitor's page needs little else, and its parts
        // went with the app's own navigation.
        //
        // Files made so import each other in a circle, and a browser runs
        // them from whichever page's code came first: an icon kept in a
        // list was read before the file that draws it had run, and the
        // page ended when that list was shown. Each module runs when the
        // first one that needs it does, whatever file holds it.
        strictExecutionOrder: true,
        codeSplitting: {
          groups: [
            {
              name: "libraries",
              test: /[\\/]node_modules[\\/]/,
              tags: ["$initial"],
              priority: 2,
            },
            { name: "app", tags: ["$initial"], priority: 1 },
            {
              name: "fields",
              test: /[\\/]components[\\/](?:views[\\/]answer-fields|fields[\\/]cell-value|public[\\/]share-access|sort-header)\.tsx$/,
              priority: 0.5,
            },
            // Small parts most pages draw with, one file for them all: each
            // was a file of its own, or tied a page to one it has no use for.
            {
              name: "dialogs",
              test: /[\\/](?:shell[\\/]dialogs|table-scroll|table-clearance|role-label|role-end|admin-list|admin-access|instant-range|cell-format|submit-guard|act|give-back|identity|narrow-screen|aggregate-labels|clipboard|back-link|card-fields|engine-mark|field-roles|figure-goal|filter-values|gestures|kept-folds|kept-form|link-lives|link-rows|signed-in-only|sum-of|template-keys|time-zones|view-patch|widget-view|words-typed|lib[\\/]limits|core[\\/]src[\\/](?:rbac|revert|scim)|icons[\\/](?:arrow-left|arrow-right|chevron-up|chevrons-down-up|chevrons-up-down|circle-x|copy|maximize-2|minus|trash))\.(?:tsx?|mjs)$/,
              includeDependenciesRecursively: false,
              priority: 0.4,
            },
            // What the pages of accounts, groups and bases share, with a
            // base's settings: merged with its nearest, it rode with a
            // table's own parts.
            {
              name: "administration",
              test: /[\\/]components[\\/](?:admin[\\/](?:account|base-choices|entity-tab|first-bases|give|program-mark|refresh-account|review)[\w-]*|settings[\\/]role-options)\.tsx?$/,
              includeDependenciesRecursively: false,
              minShareCount: 2,
              priority: 0.3,
            },
            {
              name: "shared",
              minShareCount: 2,
              entriesAware: true,
              entriesAwareMergeThreshold: 20_000,
            },
          ],
        },
      },
    },
  },
});
