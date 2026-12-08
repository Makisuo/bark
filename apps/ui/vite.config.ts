import { defineConfig } from "vite"

export default defineConfig({
	// The shell loads the built UI from disk (`file://`), so asset paths stay relative.
	base: "./",
	// Keep native CSS `light-dark()` so inline `color-scheme` on each theme's root works instead of
	// LightningCSS downleveling it to `@media (prefers-color-scheme)` against the OS appearance alone.
	build: { cssTarget: "chrome140" },
	server: { port: 5199, strictPort: true },
})
