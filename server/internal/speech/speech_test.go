package speech

import (
	"strings"
	"testing"
)

func TestParseActiveProfile(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		wantRaw string
		wantID  string
	}{
		{name: "empty", raw: "", wantRaw: "", wantID: ""},
		{name: "whitespace only", raw: " \t\n ", wantRaw: "", wantID: ""},
		{name: "valid trimmed", raw: "  interrupt-profile_1  ", wantRaw: "interrupt-profile_1", wantID: "interrupt-profile_1"},
		{name: "invalid retained", raw: " Invalid Profile ", wantRaw: "Invalid Profile", wantID: ""},
		{name: "too long", raw: "a" + strings.Repeat("b", 32), wantRaw: "a" + strings.Repeat("b", 32), wantID: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := ParseActiveProfile(tt.raw)
			if got.Raw != tt.wantRaw || got.ID != tt.wantID {
				t.Fatalf("ParseActiveProfile(%q) = %+v, want raw=%q id=%q", tt.raw, got, tt.wantRaw, tt.wantID)
			}
		})
	}
}

func TestNormalizeProfileInput(t *testing.T) {
	input, message, ok := NormalizeProfileInput("  Commands  ", true, []string{" stop ", "", "  go home "})
	if !ok || message != "" {
		t.Fatalf("valid input rejected: %q", message)
	}
	if input.Label != "Commands" || !input.Enabled || len(input.Phrases) != 2 ||
		input.Phrases[0] != "stop" || input.Phrases[1] != "go home" {
		t.Fatalf("normalized input = %+v", input)
	}

	input, message, ok = NormalizeProfileInput("Draft", false, []string{"", "  "})
	if !ok || message != "" || input.Label != "Draft" || input.Enabled || len(input.Phrases) != 0 {
		t.Fatalf("disabled empty input = %+v message=%q ok=%v", input, message, ok)
	}

	for _, tc := range []struct {
		name    string
		label   string
		enabled bool
		phrases []string
	}{
		{name: "empty label", label: " ", enabled: false},
		{name: "label too long", label: strings.Repeat("a", 65), enabled: false},
		{name: "enabled without phrases", label: "Commands", enabled: true, phrases: []string{" "}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, message, ok := NormalizeProfileInput(tc.label, tc.enabled, tc.phrases); ok || message == "" {
				t.Fatalf("invalid input accepted: message=%q ok=%v", message, ok)
			}
		})
	}
}
