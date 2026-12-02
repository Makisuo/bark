/**
 * Sites where an agent always asks the user first, whatever it does there: banks, payments, password
 * managers and account security pages, where one wrong click costs real money or a sign-in. The user can
 * add sites, or let agents in to one, in `agent-sites.json` in the profile:
 *
 *     { "ask": ["intranet.example.com", "*.corp.example"], "allow": ["paypal.com"] }
 *
 * A pattern is a host, which also covers its subdomains, or `*.` and a host for the subdomains only.
 */
import { Option, Schema } from "effect"

const DEFAULT_SENSITIVE: ReadonlyArray<string> = [
	// Password managers.
	"1password.com",
	"bitwarden.com",
	"lastpass.com",
	"dashlane.com",
	"keepersecurity.com",
	"proton.me",
	// Payments and money.
	"paypal.com",
	"stripe.com",
	"wise.com",
	"revolut.com",
	"klarna.com",
	"venmo.com",
	"cash.app",
	"coinbase.com",
	"binance.com",
	"kraken.com",
	"robinhood.com",
	"schwab.com",
	"fidelity.com",
	"vanguard.com",
	"americanexpress.com",
	"chase.com",
	"bankofamerica.com",
	"wellsfargo.com",
	"citi.com",
	"capitalone.com",
	"n26.com",
	"sparkasse.de",
	"dkb.de",
	"comdirect.de",
	"commerzbank.de",
	"deutsche-bank.de",
	"ing.de",
	"ing.com",
	"hsbc.com",
	"barclays.co.uk",
	"monzo.com",
	// Account security.
	"myaccount.google.com",
	"accounts.google.com",
	"appleid.apple.com",
	"account.apple.com",
	"account.microsoft.com",
	"account.live.com",
]

/** Any host with a label that says it is a bank: `onlinebank.example`, `bank.example.co.uk`. */
const LOOKS_LIKE_A_BANK = /(^|\.)[a-z0-9-]*bank[a-z0-9-]*\./i

export const AgentSites = Schema.Struct({
	ask: Schema.optional(Schema.Array(Schema.String)),
	allow: Schema.optional(Schema.Array(Schema.String)),
})
export type AgentSites = typeof AgentSites.Type
const decodeAgentSites = Schema.decodeUnknownOption(Schema.fromJsonString(AgentSites))

/** What `agent-sites.json` says, or nothing when it is missing or not understood. */
export const readAgentSites = (text: string | undefined): AgentSites =>
	Option.getOrElse(decodeAgentSites(text), () => ({}))

const matches = (host: string, pattern: string) => {
	const wanted = pattern.trim().toLowerCase()
	if (wanted.startsWith("*.")) return host.endsWith(wanted.slice(1))
	return host === wanted || host.endsWith(`.${wanted}`)
}

/**
 * The host a URL is for, as the lists match it: lower case, without the trailing dot DNS allows
 * (`chase.com.` is `chase.com`), and looking through `view-source:` to the page it shows.
 */
export const hostOf = (url: string): string => {
	const inner = url.replace(/^(view-source:)+/i, "")
	try {
		return new URL(inner).hostname.toLowerCase().replace(/\.+$/, "")
	} catch {
		return ""
	}
}

/** The host an agent must ask about before acting on `url`, or `null` when it may go ahead. */
export const sensitiveHost = (url: string, sites: AgentSites): string | null => {
	const host = hostOf(url)
	if (host === "") return null
	if ((sites.allow ?? []).some((pattern) => matches(host, pattern))) return null
	const listed = [...DEFAULT_SENSITIVE, ...(sites.ask ?? [])].some((pattern) => matches(host, pattern))
	return listed || LOOKS_LIKE_A_BANK.test(`${host}.`) ? host : null
}

/** Password managers' extensions, by Chrome Web Store id: their popups show and fill saved passwords. */
const PASSWORD_MANAGERS: ReadonlySet<string> = new Set([
	"nngceckbapebfimnlniiiahkandclblb", // Bitwarden
	"aeblfdkhhhdcdjpifhhbdiojplfjncoa", // 1Password
	"hdokiejnpimakedhajhdlcegeplioahd", // LastPass
	"fdjamakpfbbddfjaooikfcpapjohcfmg", // Dashlane
	"ghmbeldphafepmbegfdlkpapadhbakde", // Proton Pass
	"bfogiafebfohielmmehodmfbbebbbpei", // Keeper
	"pnlccmojcmeohlpggmfnbbiapkmbliob", // RoboForm
	"fooolghllnmhmmndgjiamiiodkpenpbb", // NordPass
])

export const isPasswordManager = (extensionId: string) => PASSWORD_MANAGERS.has(extensionId)
