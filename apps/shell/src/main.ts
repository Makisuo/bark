import { Effect, Layer } from "effect"
import { app } from "electron"
import { Browser } from "./browser.ts"
import { installMenu } from "./menu.ts"

app.setName("Bark")
// A separate profile (cookies, extensions, history) for development and tests.
if (process.env.BARK_PROFILE_DIR !== undefined) app.setPath("userData", process.env.BARK_PROFILE_DIR)

// One browser per profile: a second launch would fight the first over its storage.
if (!app.requestSingleInstanceLock()) app.exit(0)

const Main = Layer.effectDiscard(installMenu).pipe(Layer.provide(Browser.layer))

Layer.launch(Main).pipe(Effect.runFork)
