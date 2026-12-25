/**
 * The smoke run's `--only` and `--times`, as `scripts/rune.ts` passes them on from `bun run dev --smoke
 * --only checkUndo,checkPages [--times 5]`: some of its checks, made that many times in one Bark, to work on
 * one without waiting for the rest. Nothing when every check is made, as CI does.
 */

/** The checks a run can be asked for, and the engines each is of. `window` is the walk through the shell. */
export const SMOKE_CHECKS = {
	checkDownloads: ["chromium", "webkit"],
	checkUndo: ["chromium", "webkit"],
	checkAgent: ["chromium", "webkit"],
	checkContentBlocking: ["chromium", "webkit"],
	checkPages: ["chromium", "webkit"],
	checkPageMenu: ["chromium", "webkit"],
	checkLinkMenu: ["chromium", "webkit"],
	checkPageKeys: ["chromium", "webkit"],
	checkPageKeptKeys: ["chromium", "webkit"],
	checkFileUpload: ["chromium", "webkit"],
	checkPrint: ["webkit"],
	checkPermissionPrompts: ["chromium", "webkit"],
	checkLeavePage: ["chromium", "webkit"],
	checkScrolledDraw: ["chromium", "webkit"],
	checkElectronSignIns: ["chromium", "webkit"],
	checkCookieSync: ["chromium"],
	checkWidevine: ["chromium"],
	checkPasskeys: ["chromium"],
	checkDevices: ["chromium"],
	checkWidevineHandoff: ["chromium"],
	checkExtensionPopup: ["chromium"],
	checkStopLoading: ["chromium", "webkit"],
	checkRendererGone: ["chromium"],
	checkEarlyPopup: ["chromium"],
	window: ["chromium", "webkit"],
} as const satisfies Readonly<Record<string, ReadonlyArray<"chromium" | "webkit">>>

export type SmokeCheck = keyof typeof SMOKE_CHECKS

export interface SmokeOptions {
	readonly only: ReadonlySet<SmokeCheck>
	readonly times: number
}

const isCheck = (name: string): name is SmokeCheck => Object.hasOwn(SMOKE_CHECKS, name)
const isTimes = (times: number) => Number.isInteger(times) && times >= 1 && times <= 100

export const smokeOptions = (env: Readonly<Record<string, string | undefined>>): SmokeOptions | undefined => {
	if (!env.BARK_SMOKE_ONLY) return undefined
	const names = env.BARK_SMOKE_ONLY.split(",").map((name) => name.trim())
	const unknown = names.filter((name) => !isCheck(name))
	if (unknown.length > 0)
		throw new Error(
			`The smoke run has no ${unknown.join(" or ")}: it has ${Object.keys(SMOKE_CHECKS).join(", ")}`,
		)
	const times = Number(env.BARK_SMOKE_TIMES ?? 1)
	if (!isTimes(times)) throw new Error("--times takes a whole number from 1 to 100")
	const only = new Set(names.filter(isCheck))
	// The walk starts from a window just opened, so a second needs another run.
	if (times > 1 && only.has("window"))
		throw new Error("--times does not repeat window, which is made once a run")
	return { only, times }
}

/** The engines, of those given, that have one of the checks asked for. */
export const enginesFor = (engines: ReadonlyArray<string>, { only }: SmokeOptions) =>
	engines.filter((engine) => [...only].some((name) => SMOKE_CHECKS[name].some((each) => each === engine)))

/** The options among a command line's arguments, as the environment the smoke run reads. */
export const smokeEnvironment = (args: ReadonlyArray<string>): Record<string, string> => {
	const after = (flag: string) => {
		const at = args.indexOf(flag)
		if (at === -1) return undefined
		const value = args[at + 1]
		if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`)
		return value
	}
	const only = after("--only")
	const times = after("--times")
	if (only === undefined && times === undefined) return {}
	if (only === undefined) throw new Error("--times goes with --only")
	if (!args.includes("--smoke")) throw new Error("--only goes with --smoke")
	const env = { BARK_SMOKE_ONLY: only, ...(times !== undefined && { BARK_SMOKE_TIMES: times }) }
	// Said before anything is built.
	smokeOptions(env)
	return env
}
