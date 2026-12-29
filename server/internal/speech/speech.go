// Package speech owns app-side speech profile validation and active-profile
// selection policy.
package speech

import (
	"strings"
	"unicode/utf8"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
)

const (
	ActiveInterruptProfileKey = "speech_interrupt_profile"
	CapabilityTTLSeconds      = 600
	CapabilityMaxBodyBytes    = 1024
	ProfileLabelMaxRunes      = 64
)

// ActiveProfile preserves the stored raw selection separately from the
// validated active profile id (which is empty when stored data is invalid).
type ActiveProfile struct {
	Raw string
	ID  string
}

// ParseActiveProfile trims and validates a stored active-profile selection.
func ParseActiveProfile(raw string) ActiveProfile {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ActiveProfile{}
	}
	if !clients.IsSpeechProfileID(trimmed) {
		return ActiveProfile{Raw: trimmed}
	}
	return ActiveProfile{Raw: trimmed, ID: trimmed}
}

// NormalizeProfileInput trims and validates a phrase-profile mutation payload.
// It returns false with the caller-facing rejection message when invalid.
func NormalizeProfileInput(label string, enabled bool, phrases []string) (clients.SpeechPhraseProfileInput, string, bool) {
	var out clients.SpeechPhraseProfileInput
	label = strings.TrimSpace(label)
	if utf8.RuneCountInString(label) == 0 || utf8.RuneCountInString(label) > ProfileLabelMaxRunes {
		return out, "The profile was rejected. Check the label, ID, and phrases.", false
	}
	cleaned := make([]string, 0, len(phrases))
	for _, phrase := range phrases {
		trimmed := strings.TrimSpace(phrase)
		if trimmed != "" {
			cleaned = append(cleaned, trimmed)
		}
	}
	if enabled && len(cleaned) == 0 {
		return out, "The profile was rejected. Check the label, ID, and phrases.", false
	}
	return clients.SpeechPhraseProfileInput{Label: label, Enabled: enabled, Phrases: cleaned}, "", true
}
