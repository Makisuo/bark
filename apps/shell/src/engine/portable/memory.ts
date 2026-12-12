import { Channel } from "@bark/protocol/channels"
import type { Command, Event, Transport } from "./transport.ts"

/** Deterministic peer of the portable host. No DOM, network, or native processes. */
export const memoryEngine = () => {
	const commands: Command[] = []
	const listeners = new Set<(event: Event) => void>()
	const live = new Set<number>()
	let delayed = false
	const emit = (event: Event) => {
		for (const listener of listeners) listener(event)
	}
	const transport: Transport = {
		name: "Memory",
		isolatedWorlds: false,
		listen: (listener) => {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		send: (command) => {
			commands.push(command)
			const { id } = command
			if (command.op === "create") {
				live.add(id)
				if (!delayed) emit({ _tag: "Ready", id })
			}
			if (command.op === "dispose") live.delete(id)
			if (command.op === "navigate" || command.op === "ui") {
				const url = command.url
				queueMicrotask(() => {
					if (!live.has(id)) return
					emit({ _tag: "Start", id })
					emit({ _tag: "Commit", id, url })
					emit({ _tag: "Title", id, title: new URL(url).hostname || url })
					if (command.op === "ui")
						emit({ _tag: "Message", id, channel: Channel.ready, payload: null })
					emit({ _tag: "Finish", id })
				})
			}
		},
		request: async (request) => {
			if (request.op === "script") throw new Error("No JavaScript runtime in the memory engine")
			return null
		},
		quit: () => live.clear(),
	}
	return {
		transport,
		commands,
		emit,
		live,
		delayViews: () => {
			delayed = true
		},
	}
}
