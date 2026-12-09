/** How agent control's requests fail: every handler's error is a `ControlError`. */
import { ControlError, type ControlErrorReason } from "@bark/control"

export const fail = (reason: ControlErrorReason, message: string) => new ControlError({ reason, message })
