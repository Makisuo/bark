/**
 * A timer for the code Electron calls back into, which is synchronous: something to do once a delay has
 * passed, as a fiber. It waits on Effect's `Clock`, so it is tested without waiting, and it belongs to the
 * scope it is made in: what still waits when the scope closes is dropped with it, and nothing waits after. A
 * wait left behind would keep the process from ending until its delay had passed.
 */
import { type Duration, Effect, type Fiber, type Scope } from "effect"

export interface Timer {
	/** Runs `action` once `delay` has passed, in place of whatever was waiting: a debounce. */
	readonly restart: (delay: Duration.Input, action: Effect.Effect<void>) => void
	/** Runs `action` once `delay` has passed, unless something waits already: at most one per `delay`. */
	readonly startIfIdle: (delay: Duration.Input, action: Effect.Effect<void>) => void
	/** Drops what is waiting. An action that has started is not stopped. */
	readonly cancel: () => void
}

export const makeTimer: Effect.Effect<Timer, never, Scope.Scope> = Effect.gen(function* () {
	const runFork = Effect.runForkWith(yield* Effect.context<never>())
	/** The fiber waiting out its delay; one whose action has started is no longer kept. */
	let waiting: Fiber.Fiber<void> | undefined
	/** Whether something waits. Kept apart from `waiting`, which is only set once the fiber is forked. */
	let pending = false
	/** Counts the starts and cancels, so a wait that ends knows whether it is still the one that counts. */
	let turn = 0
	let closed = false

	const cancel = () => {
		turn += 1
		pending = false
		waiting?.interruptUnsafe()
		waiting = undefined
	}

	const restart = (delay: Duration.Input, action: Effect.Effect<void>) => {
		if (closed) return
		cancel()
		const mine = turn
		pending = true
		waiting = runFork(
			Effect.sleep(delay).pipe(
				Effect.andThen(
					Effect.suspend(() => {
						// From here the action is its own: the timer is idle again, and a cancel leaves it be.
						if (turn === mine) {
							pending = false
							waiting = undefined
						}
						return action
					}),
				),
			),
		)
	}

	yield* Effect.addFinalizer(() =>
		Effect.sync(() => {
			closed = true
			cancel()
		}),
	)

	return {
		restart,
		startIfIdle: (delay, action) => {
			if (!pending) restart(delay, action)
		},
		cancel,
	}
})
