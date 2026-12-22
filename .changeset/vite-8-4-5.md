---
'vite-plugin-taro': patch
'create-vite-taro': patch
---

The plugin and starter now use Vite `8.4.5`. Existing apps should pin Vite to `8.4.5` when upgrading the plugin.

Mini Program watch builds signal a DevTools reload when Rolldown writes the bundle. The plugin also updates `core-js` to `3.52.0` and `@weapp-tailwindcss/postcss` to `4.1.2`.
