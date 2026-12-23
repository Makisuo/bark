import type { linkInbox } from "../links.ts"
import { Context, type Effect, Layer, type Option, type Scope } from "effect"
import type { BrowserState, WindowTranslucency } from "@bark/protocol"
import type { MessageBox } from "@bark/engine/desktop"
import type { PageAdapter } from "../engine/portable/platform.ts"
import type { NativeEngine } from "../engine/portable/native.ts"
import type { HostDesktop } from "../engine/portable/desktop.ts"
import type { developmentBrowser } from "../runtime.ts"
import type { SyncPlatform } from "../sync/host.ts"
import type { NativeBridgeDefinition } from "./NativeBridge.ts"
import type { CookieKey } from "../content/profile-store.ts"

type Ask = NativeBridgeDefinition["ask"]
type Write = NativeBridgeDefinition["write"]

/** Explicit host window and shell capabilities owned by the OS platform. */
export interface PlatformCapabilities {
	/** Intercepts quit events (`quit asked` / `quit`) so the browser can confirm or hold shutdown. */
	readonly holdsQuit: boolean
	/** Drives sidebar slide animations from a native display link (`sidebarClock` / `SidebarFrame`). */
	readonly sidebarClock: boolean
	/** Native process renders toasts, link previews and window theme scheme (`toast`, `linkPreview`, `scheme`). */
	readonly nativeChrome: boolean
	/** Window translucency capability reported to Settings and `HostWindow.translucency`. */
	readonly translucency: WindowTranslucency
	/** Whether the host answers `sight` (window server occlusion) queries. */
	readonly supportsSight: boolean
}

/** Installed once per application. NativeBridge and the desktop it serves are fresh on each restart. */
export class RunePlatform extends Context.Service<
	RunePlatform,
	{
		readonly binary: string
		/** What the native process is told in its environment each time it starts, besides what every host's is. */
		readonly nativeEnvironment?: Readonly<Record<string, string>>
		readonly incoming: ReturnType<typeof linkInbox>
		readonly capabilities: PlatformCapabilities
		readonly profile: {
			readonly directory: string
			readonly check?: (root: string) => void
			readonly receiveLinks?: (root: string) => Effect.Effect<void, never, Scope.Scope>
		}
		/**
		 * Where an update's old Bark leaves its window's last frame (`macos/handoff.ts`), which the first native
		 * process of the new one opens behind (`RuneHandoff`). Only where the app updates itself.
		 */
		readonly handoff?: string
		readonly packaged?: HostDesktop["packaged"]
		readonly updater?: Parameters<typeof developmentBrowser>[3]
		readonly desktop: (
			bridge: NativeBridgeDefinition,
			attached: () => boolean,
			smoke: boolean,
		) => HostDesktop
		readonly security?: {
			readonly sync?: (ask: Ask) => SyncPlatform
			/**
			 * The key the profiles' cookie stores in `root` are encrypted with: the login keychain's on macOS, a file the
			 * desktop's secret store seals on Windows and Linux. Without one, a key made for the run, which keeps nothing.
			 */
			readonly cookieKey?: (root: string) => Layer.Layer<CookieKey>
		}
		readonly picture?: (ask: Ask, url: string, side: number) => Effect.Effect<Option.Option<string>>
		readonly menu?: (
			browser: { state: () => BrowserState; onChange: (listener: () => void) => () => void },
			write: Write,
		) => Effect.Effect<void, never, Scope.Scope>
		readonly alert?: (box: MessageBox) => string | undefined
	}
>()("bark/rune/Platform") {}

type RuneEngine = NativeEngine | PageAdapter

export const connectEngine = (
	engine: RuneEngine,
	native: Pick<NativeBridgeDefinition, "pages">,
	root: string,
) => ("layer" in engine ? { ...engine, stamp: {} } : native.pages(engine, root))

/** Page adapters available in the linked build, independent of OS facilities. */
export class RuneEngines extends Context.Service<RuneEngines, readonly [RuneEngine, ...Array<RuneEngine>]>()(
	"bark/rune/Engines",
) {
	static readonly layer = (first: RuneEngine, ...rest: Array<RuneEngine>) =>
		Layer.succeed(RuneEngines, [first, ...rest])
}
