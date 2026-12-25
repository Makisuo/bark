/** What an agent did in one run, read from Claude Code's `--output-format stream-json`. */

export interface Call {
	readonly tool: string
	/** The command of a `Bash` call, the path of a file tool's. */
	readonly input: string
	readonly output: string
}

export interface Transcript {
	readonly calls: ReadonlyArray<Call>
	/** Its last message. */
	readonly answer: string
	readonly turns: number
	readonly outputTokens: number
	/** What the run would have cost at API prices; a subscription is not charged it. */
	readonly listPrice: number
	readonly seconds: number
	/** Why there is no result to grade: a usage limit, a crash. */
	readonly failure: string | null
}

interface Block {
	readonly type: string
	readonly id?: string
	readonly tool_use_id?: string
	readonly name?: string
	readonly input?: { readonly command?: string; readonly file_path?: string; readonly pattern?: string }
	readonly content?: string | ReadonlyArray<{ readonly text?: string }>
}

interface Event {
	readonly type: string
	readonly message?: { readonly content?: string | ReadonlyArray<Block> }
	readonly is_error?: boolean
	readonly result?: string
	readonly num_turns?: number
	readonly duration_ms?: number
	readonly total_cost_usd?: number
	readonly usage?: { readonly output_tokens?: number }
}

const textOf = (content: Block["content"]) =>
	content === undefined
		? ""
		: typeof content === "string"
			? content
			: content.map((part) => part.text ?? "").join("\n")

export const readTranscript = (jsonl: string): Transcript => {
	const inputs = new Map<string, { readonly tool: string; readonly input: string }>()
	const calls: Array<Call> = []
	let result: Event | undefined
	for (const line of jsonl.split("\n")) {
		if (!line.startsWith("{")) continue
		// SAFETY: Claude Code writes these events; every field read here is optional.
		const event = JSON.parse(line) as Event
		if (event.type === "result") result = event
		const content = event.message?.content
		if (content === undefined || typeof content === "string") continue
		for (const block of content) {
			if (block.type === "tool_use" && block.id !== undefined)
				inputs.set(block.id, {
					tool: block.name ?? "",
					input: block.input?.command ?? block.input?.file_path ?? block.input?.pattern ?? "",
				})
			if (block.type === "tool_result" && block.tool_use_id !== undefined) {
				const call = inputs.get(block.tool_use_id)
				if (call !== undefined) calls.push({ ...call, output: textOf(block.content) })
			}
		}
	}
	return {
		calls,
		answer: result?.result ?? "",
		turns: result?.num_turns ?? 0,
		outputTokens: result?.usage?.output_tokens ?? 0,
		listPrice: result?.total_cost_usd ?? 0,
		seconds: (result?.duration_ms ?? 0) / 1000,
		failure:
			result === undefined
				? "Claude Code ended without a result"
				: result.is_error === true
					? (result.result ?? "Claude Code reported an error")
					: null,
	}
}
