/** The Release workflow's steps, as its file has them, for the tests that run them. */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

/** The shell of the step `name` in the workflow's `job`. */
export const stepOf = (job: string, name: string) => {
	const workflow = readFileSync(
		join(import.meta.dirname, "../../../.github/workflows/release.yaml"),
		"utf8",
	)
	const jobs = workflow.slice(workflow.indexOf("\njobs:\n")).split(/\n {4}(?=[a-z]+:\n)/)
	const steps = jobs.find((each) => each.startsWith(`${job}:\n`))?.split(/\n {12}- /) ?? []
	const step = steps.find((each) => each.startsWith(`name: ${name}\n`))
	const run = step?.match(/\n {14}run: (?:\|\n([\s\S]*)|(.*))/)
	const script = run?.[1]?.replaceAll(/^ {18}/gm, "") ?? run?.[2]
	if (script === undefined) throw new Error(`release.yaml has no step "${name}" in its job ${job}`)
	return script
}

/** Runs a step's shell as GitHub does, and gives what it printed: it must succeed. */
export const runStep = (script: string, cwd: string, env: Readonly<Record<string, string>>) => {
	const ran = spawnSync("bash", ["-e", "-c", script], {
		cwd,
		env: { ...process.env, ...env },
		encoding: "utf8",
	})
	if (ran.status !== 0) throw new Error(`The step failed (${ran.status}): ${ran.stdout}${ran.stderr}`)
	return ran.stdout
}

/** What Publish does with a build and the patches, in `folder`, up to the publishing itself. */
export const publishSteps = (folder: string, env: Readonly<Record<string, string>>) => {
	const release = join(folder, "release")
	runStep(stepOf("publish", "Check the build is there"), release, env)
	runStep(stepOf("publish", "Name the patches in the feed"), folder, env)
	runStep(stepOf("publish", "Name the installer for the latest release, and sum every file"), release, env)
}
