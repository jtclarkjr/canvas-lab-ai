# Svelte tooling for TypeScript 7.1 RC

These packages come from the upstream Svelte Language Tools release PR at commit [`17cc6a19074f3a083aaa24968ddb125a207c3582`](https://github.com/sveltejs/language-tools/tree/17cc6a19074f3a083aaa24968ddb125a207c3582). They provide the checker and content mapper before those versions are published. The lockfile uses local tarballs so the experiment can be installed from a fresh checkout.

From a checkout of that commit with Node.js 26.14.0 and pnpm 10.34.9, the build ran:

```sh
pnpm install --frozen-lockfile
pnpm --filter svelte-check build
pnpm --filter @sveltejs/ts-content-mapper build
cp LICENSE packages/svelte-check/LICENSE
cp LICENSE packages/load-config/LICENSE
cp LICENSE packages/typescript-content-mapper/LICENSE
pnpm --filter svelte-check pack --pack-destination "$pack_dir"
pnpm --filter @sveltejs/ts-content-mapper pack --pack-destination "$pack_dir"
pnpm --filter @sveltejs/load-config pack --pack-destination "$pack_dir"
pnpm --filter svelte2tsx pack --pack-destination "$pack_dir"
```

Set `pack_dir` to an absolute output directory. Verify the archived packages with `shasum -a 256 -c SHA256SUMS` from this directory.

The Bun patch for `@storybook/svelte-vite` passes its existing TypeScript 5 compiler to Svelte docgen. The app and Svelte checker use TypeScript 7.1 RC.
