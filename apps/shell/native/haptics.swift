// Plays the trackpad's haptic feedback for the shell (`src/haptics.ts`), which Electron cannot: each line
// on stdin names a pattern, `alignment`, `level` or `generic`, played at once. A Force Touch trackpad
// plays it while a finger is on it; anything else ignores it.
import AppKit

let performer = NSHapticFeedbackManager.defaultPerformer

while let line = readLine() {
	let pattern: NSHapticFeedbackManager.FeedbackPattern
	switch line {
	case "alignment": pattern = .alignment
	case "level": pattern = .levelChange
	default: pattern = .generic
	}
	performer.perform(pattern, performanceTime: .now)
}
