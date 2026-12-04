/** The events proxy's Worker: everything it does is `proxy.ts`. */
import { type Env, handle } from "./proxy.ts"

export default { fetch: (request, env) => handle(request, env) } satisfies ExportedHandler<Env>
