/** Scores, and the table that shows labels side by side. */

export interface Score {
	readonly case: string
	readonly split: "tune" | "hold"
	readonly run: number
	readonly checks: Readonly<Record<string, boolean>>
	readonly turns: number
	readonly outputTokens: number
	readonly listPrice: number
	readonly seconds: number
}

export interface Labelled {
	readonly label: string
	readonly scores: ReadonlyArray<Score>
}

const mean = (values: ReadonlyArray<number>) =>
	values.length === 0 ? Number.NaN : values.reduce((sum, value) => sum + value, 0) / values.length

/** The share of its checks a run passed. */
export const shareOf = (score: Score) => mean(Object.values(score.checks).map(Number))

/** Each case counts once, however many runs it had. */
const overall = (scores: ReadonlyArray<Score>) =>
	mean([...Map.groupBy(scores, (score) => score.case).values()].map((runs) => mean(runs.map(shareOf))))

const percent = (value: number) => (Number.isNaN(value) ? "–" : `${Math.round(value * 100)}%`)

export const table = (labels: ReadonlyArray<Labelled>): string => {
	const rows = [["case", "check", ...labels.map(({ label }) => label)]]
	const all = labels.flatMap(({ scores }) => scores)
	for (const split of ["tune", "hold"]) {
		const names = [...new Set(all.filter((score) => score.split === split).map((score) => score.case))]
		for (const name of names) {
			const of = labels.map(({ scores }) => scores.filter((score) => score.case === name))
			const checks = [...new Set(of.flat().flatMap((score) => Object.keys(score.checks)))]
			for (const check of checks)
				rows.push([
					name,
					check,
					...of.map((scores) => {
						const runs = scores.filter((score) => check in score.checks)
						return `${runs.filter((score) => score.checks[check]).length}/${runs.length}`
					}),
				])
		}
		rows.push([
			`**${split}**`,
			"all",
			...labels.map(({ scores }) => percent(overall(scores.filter((score) => score.split === split)))),
		])
	}
	const measures: ReadonlyArray<readonly [string, (score: Score) => number]> = [
		["turns a run", (score) => score.turns],
		["output tokens a run", (score) => score.outputTokens],
		["seconds a run", (score) => score.seconds],
	]
	for (const [name, of] of measures)
		rows.push([name, "", ...labels.map(({ scores }) => String(Math.round(mean(scores.map(of)))))])
	const [head = [], ...body] = rows
	return [head, head.map(() => "---"), ...body].map((row) => `| ${row.join(" | ")} |`).join("\n")
}
