/** Public feeds use a fresh connection, without the profile's cookies, redirects or ambient credentials. */
import { Effect } from "effect"
import { lookup } from "node:dns"
import { get } from "node:https"
import { BlockList, isIP } from "node:net"

const reserved = new BlockList()
for (const [network, bits] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] as const)
	reserved.addSubnet(network, bits)

export const publicFeedAddress = (address: string) => isIP(address) === 4 && !reserved.check(address)

/** Check the very address used by the socket, with no second resolution between check and connect. */
export const readModFeed = (url: string) =>
	Effect.tryPromise(
		(signal) =>
			new Promise<string>((resolve, reject) => {
				const target = new URL(url)
				if (
					target.protocol !== "https:" ||
					target.port ||
					target.username ||
					target.password ||
					isIP(target.hostname)
				) {
					reject(new Error("Unsupported feed address"))
					return
				}
				const request = get(
					target,
					{
						agent: false,
						signal,
						family: 4,
						headers: { Accept: "application/json" },
						lookup: (host, _, done) =>
							lookup(host, { family: 4 }, (error, address) => {
								if (error || !publicFeedAddress(address))
									done(error ?? new Error("Private address"), "", 4)
								else done(null, address, 4)
							}),
					},
					(response) => {
						response.on("error", reject)
						if (response.statusCode !== 200) {
							response.destroy()
							reject(new Error("Feed unavailable"))
							return
						}
						const chunks: Array<Buffer> = []
						let bytes = 0
						response.on("data", (chunk: Buffer) => {
							bytes += chunk.length
							if (bytes > 512 * 1024) response.destroy(new Error("Feed too large"))
							else chunks.push(chunk)
						})
						response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
					},
				)
				request.on("error", reject)
			}),
	).pipe(Effect.timeout("12 seconds"))
