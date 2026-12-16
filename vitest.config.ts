import { defineConfig } from "vitest/config"

export default defineConfig({
	test: {
		projects: [
			"apps/*",
			"packages/*",
			// The repository's own checks (`scripts/promises.ts`, `scripts/page-features.ts`).
			{ test: { name: "scripts", include: ["scripts/*.test.ts"] } },
		],
	},
})
