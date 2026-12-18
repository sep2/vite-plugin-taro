# Factory HMR: first access after an edit

In the Mini Program development server, Rolldown 1.5.1 generates the initial application factories and subsequent updates with the same `DevEngine.renderPatch` API. One App-owned runtime caches factories separately from exports. Native shell execution, dynamic imports and an unopened Page's static imports all use the current factory on first access.

See the [implementation guide](../../docs/src/content/docs/references/hmr-implementation.md) for package placement, delivery ordering and recovery.

## Reproduce [#32](https://github.com/sep2/vite-plugin-taro/issues/32)

Run each command separately from the repository root, with WeChat DevTools authorized as described in the [demo README](./README.md).

```sh
pnpm --filter hmr-stress-demo test-devtools:cold-imports
pnpm --filter hmr-stress-demo test-interpreter:cold-imports
```

The [case](./scripts/cold-imports.ts) adds a dynamic import to the primary Page and a static dependency to the mirror Page in a disposable project. It edits each dependency twice, waiting for the App to acknowledge each edit. At all four checkpoints the execution log must still be empty.

The first import must execute only `latest`. A second import must return the same namespace. The first navigation to the mirror Page must execute only `page:latest`. The case checks the native Page identity, input value, build identity and simulator console.

The [plugin integration tests](../../packages/vite-plugin-taro/src/node/plugins/mini/dev/dev-host.integration.test.ts) also exercise an untouched static parent, a late named package archive, shared CommonJS and ESM exports, module metadata, missed file events and cumulative delivery with delayed acknowledgements.
