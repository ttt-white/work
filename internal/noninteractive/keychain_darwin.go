//go:build darwin && !ios

package noninteractive

import (
	"fmt"

	"github.com/ebitengine/purego"
)

// Set the process policy before WebKit starts, including in development,
// packaged apps and test binaries. Never open a keychain or change its ACL.
// A missing or ineffective policy must stop startup before any window opens.
func init() {
	lib, err := purego.Dlopen("/System/Library/Frameworks/Security.framework/Security", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		panic(err)
	}
	defer purego.Dlclose(lib)
	var setAllowed func(uint8) int32
	var getAllowed func(*uint8) int32
	purego.RegisterLibFunc(&setAllowed, lib, "SecKeychainSetUserInteractionAllowed")
	purego.RegisterLibFunc(&getAllowed, lib, "SecKeychainGetUserInteractionAllowed")
	if status := setAllowed(0); status != 0 {
		panic(fmt.Sprintf("cannot disable Work process Keychain UI: %d", status))
	}
	allowed := uint8(1)
	if status := getAllowed(&allowed); status != 0 || allowed != 0 {
		panic(fmt.Sprintf("cannot confirm noninteractive Work process: %d, allowed=%d", status, allowed))
	}
}
