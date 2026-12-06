/**
 * How many people use Bark, counted even when they do not share usage (`telemetry.ts`). Once a day, an
 * install that has been asked sends `app_active` under a new random id made for that one event, carrying
 * nothing but whether it is the install's first of the week and of the month. Nothing ties one day's to the
 * next, or to the install's id, so it says only that one more Bark was open that day.
 *
 * In Maple: the day's `app_active` events are the day's users, those with `new_week` the week's, and those
 * with `new_month` the month's. The day is UTC's, as Maple's.
 */
import type { Usage } from "./usage.ts"

/** A UTC day, as `2026-12-06`. */
export const dayOf = (now: Date) => now.toISOString().slice(0, 10)

/** The Monday of a day's ISO week, as a day, so two days of one week have the same. */
const weekOf = (day: string) => {
	const date = new Date(`${day}T00:00:00.000Z`)
	date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
	return dayOf(date)
}

const monthOf = (day: string) => day.slice(0, 7)

/** The day's `app_active`, or nothing when the install already sent it on `last`, the day it last did. */
export const activeUsage = (last: string | null, today: string): Usage | undefined =>
	last === today
		? undefined
		: {
				name: "app_active",
				attributes: {
					new_week: last === null || weekOf(last) !== weekOf(today),
					new_month: last === null || monthOf(last) !== monthOf(today),
				},
			}
