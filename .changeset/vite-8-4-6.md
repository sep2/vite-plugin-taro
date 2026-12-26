---
'vite-plugin-taro': patch
'create-vite-taro': patch
---

The plugin and starter now use Vite `8.4.6` with Rolldown `1.6.0`. Pin Vite to `8.4.6` in existing apps when upgrading the plugin.

Mini Program builds support Rolldown’s new helper for `import(...).then(...)` callbacks. The plugin also updates `@vitejs/plugin-react` to `6.4.0` and `@weapp-tailwindcss/postcss` to `4.1.3`.
