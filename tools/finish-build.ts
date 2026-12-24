import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

import { fetchModels } from "../src/lib/ocr/models.ts";

const OUTPUT = "dist";
const STANDALONE = ".next/standalone";
const STANDALONE_CONTENTS = new Set([".next", "node_modules", "package.json", "server.js"]);

/** Packages that open their own files at run time or start in a worker, which Next.js tracing does not notice. */
const WHOLE_PACKAGES = ["playwright-core", "@hyzyla/pdfium", "node-llama-cpp", "onnxruntime-node"];
/** 300 MB of source code and binaries for other platforms that the packages above bring along. */
const UNUSED_FILES =
  /gitRelease\.bundle$|onnxruntime-node\/bin\/napi-v\d+\/(?:darwin|win32|linux\/arm64)/;

async function copyWholePackages(): Promise<void> {
  const copied = new Set<string>();
  for (const name of WHOLE_PACKAGES) await copyPackage("node_modules", name, copied);
}

/** Copies a package and everything it depends on, keeping pnpm's layout of real folders and links. */
async function copyPackage(directory: string, name: string, copied: Set<string>): Promise<void> {
  const source = await realpath(path.join(directory, name));
  const target = path.join(STANDALONE, path.relative(process.cwd(), source));
  const link = path.join(STANDALONE, path.relative(process.cwd(), directory), name);
  if (path.resolve(link) !== path.resolve(target)) {
    await rm(link, { recursive: true, force: true });
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(path.relative(path.dirname(link), target), link);
  }
  if (copied.has(source)) return;
  copied.add(source);
  await cp(source, target, {
    recursive: true,
    filter: (file) => !UNUSED_FILES.test(file),
  });

  const manifest = JSON.parse(await readFile(path.join(source, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  const siblings = source.slice(0, -name.length);
  const dependencies = { ...manifest.dependencies, ...manifest.optionalDependencies };
  for (const dependency of Object.keys(dependencies)) {
    if (existsSync(path.join(siblings, dependency))) {
      await copyPackage(siblings, dependency, copied);
    }
  }
}

/** Microsoft's collector. Official builds of ONNX Runtime report to it by default since version 1.29. */
const TELEMETRY_HOST = "events.data.microsoft.com";

/** Teams are promised that nothing leaves the container, so a library that reports usage must not ship. */
async function refuseTelemetry(): Promise<void> {
  for (const entry of await readdir(STANDALONE, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(node|so[.\d]*)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    if ((await readFile(file)).includes(TELEMETRY_HOST)) {
      throw new Error(`${file} sends telemetry. Use a version without it.`);
    }
  }
}

/** Next.js traces the whole working directory, which would include local data and secrets. */
async function removeStrayFiles(): Promise<void> {
  for (const name of await readdir(STANDALONE)) {
    if (!STANDALONE_CONTENTS.has(name)) await rm(path.join(STANDALONE, name), { recursive: true });
  }
}

/**
 * Next.js generates random draft-mode keys on every build. The app has no draft mode, so replacing them
 * with constants costs nothing and makes the output reproducible.
 */
async function fixGeneratedKeys(): Promise<void> {
  const manifestPath = path.join(STANDALONE, ".next/prerender-manifest.json");
  const { preview } = JSON.parse(await readFile(manifestPath, "utf8")) as {
    preview: Record<string, string>;
  };
  const replacements = Object.entries(preview).map(([name, value]) => {
    const constant = createHash("sha256").update(name).digest("hex").slice(0, value.length);
    return [value, constant] as const;
  });

  const root = path.join(STANDALONE, ".next");
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(js|json)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const original = await readFile(file, "utf8");
    const fixed = replacements.reduce((text, [from, to]) => text.replaceAll(from, to), original);
    if (fixed !== original) await writeFile(file, fixed);
  }
}

/** Workers resolve their packages from the app's own node_modules, next to where the Dockerfile puts them. */
async function bundleWorkers(): Promise<void> {
  await build({
    entryPoints: {
      "redaction-worker": "src/lib/redaction/worker.ts",
      "check-worker": "src/lib/checks/worker.ts",
    },
    outdir: STANDALONE,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    legalComments: "none",
    external: ["@hyzyla/pdfium", "node-llama-cpp", "onnxruntime-node", "sharp"],
  });
}

async function bundleSupervisor(): Promise<void> {
  await build({
    entryPoints: ["server/main.ts"],
    outfile: path.join(OUTPUT, "main.js"),
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    legalComments: "none",
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  });
}

await removeStrayFiles();
await copyWholePackages();
await refuseTelemetry();
await fixGeneratedKeys();
await fetchModels(path.join(STANDALONE, "ocr-models"));
await bundleWorkers();
await bundleSupervisor();
