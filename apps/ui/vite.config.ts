import { defineConfig } from "vite"

export default defineConfig({
	// The shell loads the built UI from disk (`file://`), so asset paths stay relative.
	base: "./",
	server: { port: 5199, strictPort: true },
})
