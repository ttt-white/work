//go:build darwin && !ios

package backend

import (
	"testing"

	"github.com/ebitengine/purego"
)

// Read only the process flag. Do not probe by trying to access a real item.
// Under native tags this also checks that launching MyGo kept the policy.
func TestKeychainInteractionDisabled(t *testing.T) {
	lib, err := purego.Dlopen("/System/Library/Frameworks/Security.framework/Security", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		t.Fatal(err)
	}
	defer purego.Dlclose(lib)
	var getAllowed func(*uint8) int32
	purego.RegisterLibFunc(&getAllowed, lib, "SecKeychainGetUserInteractionAllowed")
	allowed := uint8(1)
	if status := getAllowed(&allowed); status != 0 || allowed != 0 {
		t.Fatalf("Keychain interaction policy: status=%d allowed=%d", status, allowed)
	}
}
